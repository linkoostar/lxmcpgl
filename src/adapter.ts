/**
 * UpstreamAdapter — 多上游统一适配层
 *
 * 每个上游（领星元工具模式、Sif 扁平 MCP、卖家精灵、NocoDB…）实现此接口。
 * 新增 upstream 只需要写一个 adapter + upstreams 表插一行。
 *
 * 现有 UpstreamClient (upstream.ts) 不动，LingxingMetaAdapter 包一层它。
 */

import type { UpstreamClient } from './upstream.js';
import { withExternalSignal, UpstreamError } from './upstream.js';
import { classifyByName } from './config.js';

/** 诊断日志开关：默认关闭，仅 GW_DIAG=1 时打印上游原始响应结构 */
const GW_DIAG = process.env.GW_DIAG === '1' || process.env.GW_DIAG === 'true';

/** upstream 配置行（从 upstreams 表读） */
export interface UpstreamConfig {
  id: string;
  name: string;
  url: string;
  api_key?: string;
  adapter: string;
  active: number;
  sync_strategy: string;
  shop_field: string;
  notes?: string;
  headers?: string; // JSON string of { "x-api-key": "xxx", ... }
}

/** 标准化的工具定义（用于同步到 tools 表） */
export interface StandardTool {
  tool_id: string;         // 上游原始 tool_id
  exposed_name?: string;   // MCP tools/list 里暴露的名字（默认 tool_id）
  name?: string;           // 中文/可读名
  description?: string;
  input_schema?: string | null;
  tool_type?: 'read' | 'write' | 'other';
}

/** 上游返回的结构化错误（保留原始 code / traceId，供统一错误信封使用） */
export interface UpstreamErrorInfo {
  code?: number | string;
  message: string;
  trace_id?: string;
  raw?: unknown;
}

/** MCP tools/call 的返回（标准化 content） */
export interface McpCallResult {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
  upstreamError?: UpstreamErrorInfo;
  /** 空壳数据标记（detectEmptyShell 的结果透传） */
  emptyShell?: { isEmpty: boolean; effectiveRows: number; warn: string | null };
  /** structuredContent（标准 MCP 字段，部分上游返回结构化 JSON 而非文本） */
  structuredContent?: unknown;
}

/** Adapter 接口 — 所有上游必须实现 */
export interface UpstreamAdapter {
  /** 这个 adapter 能不能处理某个 config */
  canHandle(config: UpstreamConfig): boolean;

  /**
   * 列出上游所有可用工具（用于 tools 同步）
   * @param config     upstream 配置
   * @param callerName 调用者标识（用于 Headers 里 {caller} 占位符替换；同步传 'gateway'）
   * @returns 标准化工具列表
   */
  listTools(config: UpstreamConfig, callerName?: string): Promise<StandardTool[]>;

  /**
   * 调上游工具（MCP tools/call 转发）
   * @param config     upstream 配置
   * @param toolId     上游原始 tool_id（不是 exposed_name）
   * @param args       工具参数
   * @param opts       可选：signal — 客户端 cancelled 通知到达时 abort 上游请求；
   *                   callerName — 调用者标识（Headers 里 {caller} 占位符替换，如 amzkzc 的 X-Client-Id）
   * @returns MCP content 格式
   */
  callTool(
    config: UpstreamConfig,
    toolId: string,
    args: Record<string, unknown>,
    opts?: { signal?: AbortSignal; callerName?: string }
  ): Promise<McpCallResult>;

  /**
   * 从 call 返回里挖上游的 cost_credits / ￥ / token 消耗
   * 用于 cost_logs 费用分摊
   * @returns credits 数 or null（上游不返回 cost）
   */
  extractCost(contentText: string | null | undefined): number | null;

  /** 可选：同步 shop 列表（供 shops 表） */
  listShopIds?(config: UpstreamConfig): Promise<Array<{ sid: string; name?: string; country?: string; seller_id?: string }>>;

  /** 可选：轻量探活（健康检查用），不抛错，返回是否连通 */
  probe?(config: UpstreamConfig): Promise<boolean>;
}

/** 从上游错误对象里尽量挖出 traceId / requestId */
function pickTraceId(obj: any): string | undefined {
  if (!obj) return undefined;
  const d = obj.data ?? obj;
  return d?.traceId ?? d?.trace_id ?? d?.requestId ?? d?.request_id ?? obj?.traceId;
}

/**
 * 领星等上游**从不返回 JSON-RPC error**——所有业务错误（102 Schema 过期、403 权限等）
 * 都包在 result.content[].text 里：{"code":403,"msg":"...","success":false}
 * 解析 content text JSON，检测 code !== 1（或 code !== 0 视上游而定）或 success === false。
 * 返回 UpstreamErrorInfo；没有业务错误返回 null。
 */
/**
 * 领星等上游的业务响应都是**双层结构**：
 *   外层: {"success":true, "code":1, "msg":"操作成功", "data":{...}}
 *   内层: {"success":false, "code":0, "msg":"页条数必须在20,50...范围内", "data":null}
 * 外层几乎永远是 success=true code=1（不管业务成功与否），
 * 真正的业务错误藏在内层 data 里！
 *
 * 历史 bug：只查外层 → 参数校验失败、权限不够等业务错误被静默放行 →
 * Agent 拿空 data.list 继续算 → 出错误结论（成本>售价等）。
 */
/**
 * 上游错误纯文本的前缀特征。
 *
 * 只有以这些前缀开头的纯文本才可能是「上游错误」——错误场景才去挖嵌入式 JSON，
 * 避免成功响应里出现的普通 {...} 片段被当成错误体（误判为业务失败）。
 */
const UPSTREAM_ERROR_TEXT_RE = /^\s*(?:call failed|upstream error|internal error|request failed|failed)\b/i;

/**
 * 解析纯 JSON 文本；markdown 代码围栏包裹的 JSON 也算（剥围栏后再解析）。
 * 解析失败返回 null（不抛错）。
 */
function parseJsonBody(text: string): any | null {
  try { return JSON.parse(text); } catch { /* 不是纯 JSON */ }
  const m = text.match(/^\s*```[ \t]*(?:json|javascript|js)?[ \t]*\r?\n([\s\S]*?)\r?\n?```\s*$/i);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { /* 围栏里也不是 JSON */ }
  return null;
}

/**
 * 从上游错误纯文本里挖嵌入式 JSON。
 * 领星 HTTP 422 错误格式: "call failed, status: 422, response: {\"code\":102,...}"
 * 这种纯文本 JSON.parse 会失败，但里面的 response: {...} 子串是有效 JSON。
 *
 * 适用范围：仅错误场景（文本本身是纯 JSON，或以 call failed 一类上游错误前缀开头）。
 * 成功响应里的普通文本不参与提取 —— 否则文本中任意 {...} 片段都可能被误判成业务错误。
 */
function extractEmbeddedJson(text: string): any | null {
  // ① 文本本身是纯 JSON（成功/失败响应的正常形态）
  const direct = parseJsonBody(text);
  if (direct !== null) return direct;
  // ② 不是纯 JSON：只有像上游错误前缀的文本才继续尝试提取
  if (!UPSTREAM_ERROR_TEXT_RE.test(text)) return null;
  // 模式 1: "response: {...}" 或 "response: \"{...}\""
  const respM = text.match(/response:\s*"((?:[^"\\]|\\.)*)"/);
  if (respM) {
    try { return JSON.parse(respM[1]); } catch { /* 继续 */ }
  }
  // 模式 2: 最后一个 {...} 块 — 纯 JSON 嵌在描述文本里
  const lastBrace = text.lastIndexOf('{');
  const lastClose = text.lastIndexOf('}');
  if (lastBrace >= 0 && lastClose > lastBrace) {
    const chunk = text.slice(lastBrace, lastClose + 1);
    try { return JSON.parse(chunk); } catch { /* 放弃 */ }
  }
  return null;
}

type BizErrorMode = 'lingxing-meta' | 'flat-mcp';

/**
 * 业务错误检测 —— 按 adapter 区分成功码口径：
 *  - lingxing-meta：领星双层响应（外层 code=1 成功 / 内层 code !== 1 失败）
 *  - flat-mcp：其他扁平 MCP 上游；成功码可能是 0 / 1 / 200，业务对象本身也可能带数字 code 字段。
 *    因此只在「显式失败标记」或「明显的响应信封 + 非成功码」时才判业务错误。
 */
function detectBizErrorInContent(content: Array<{ type: string; text?: string }>, mode: BizErrorMode = 'lingxing-meta'): UpstreamErrorInfo | null {
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (!part || part.type !== 'text' || typeof part.text !== 'string') continue;
    let parsed: any = extractEmbeddedJson(part.text);
    if (!parsed || typeof parsed !== 'object') continue;

    // ① 外层 success=false → 直接业务错误
    if (parsed.success === false) {
      return buildUpstreamError(parsed);
    }

    if (mode === 'lingxing-meta') {
      // ② 外层 code > 100 → 明确业务错误（领星 102/403/...）
      if (typeof parsed.code === 'number' && parsed.code !== 1 && parsed.code !== 0 && parsed.code > 100) {
        return buildUpstreamError(parsed);
      }

      // ====== 内层 data 检测（领星双层响应的真正业务状态藏这里）======
      //
      // 领星双层结构：
      //   外层: {"success":true, "code":1, "msg":"操作成功", "data":{内层}}
      //   内层成功: {"code":1, "msg":"成功", "list":[...]}  ← 数据直接塞内层，没有 nested data
      //   内层失败: {"success":false, "code":0, "msg":"参数非法", "data":null}
      //
      // 之前条件⑤（msg非空 + inner.data=null/undefined）过度触发：
      // 内层成功时也会有 msg="成功" 且 inner.data=undefined（因为数据直接塞 inner）→ 成功被误判为错误。
      // 删掉条件⑤，领星失败一定有 success=false 或 code!==1，③④ 足够。
      const inner = parsed.data;
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        // ③ 内层 success=false → 业务错误（最常见的"假成功"信号）
        if (inner.success === false) {
          return buildUpstreamError({ ...parsed, ...inner, code: inner.code ?? parsed.code });
        }
        // ④ 内层 code !== 1 → 业务错误（领星成功码是 1，0 表示失败）
        //    注意：只有 inner.code 确实存在（不是 undefined）时才检查，
        //    扁平成功响应（内层就是 {code:1, list:[...]}）会被正确放行
        if (typeof inner.code === 'number' && inner.code !== 1) {
          return buildUpstreamError({ ...parsed, ...inner, code: inner.code });
        }
      }
    } else {
      // flat-mcp：响应信封体（带 success/msg/message/data/result 等信封字段）且 code 不是常见成功码
      const hasEnvelopeHint =
        typeof parsed.code === 'number' &&
        ('success' in parsed || 'msg' in parsed || 'message' in parsed || 'data' in parsed || 'result' in parsed);
      if (hasEnvelopeHint && parsed.code !== 0 && parsed.code !== 1 && parsed.code !== 200) {
        return buildUpstreamError(parsed);
      }
    }

    // ⑤ HTTP 风格 status >= 400 + 明确 error 标记 → 业务错误
    //    西柚 DownstreamError: {status:504, data:{status:504, error:true, message:"..."}}
    //    必须同时满足：status>=400 + error:true（内层或外层）
    //    评审：领星订单/刊登/物流等业务对象里恰好有 status 字段（业务状态码 400/500/504 等），
    //    只看 status>=400 会把正常数据当成错误丢掉。加 error:true 前置条件后不会误判。
    const hasErrorFlag = parsed.error === true || parsed.data?.error === true;
    const highStatus = (typeof parsed.status === 'number' && parsed.status >= 400) ||
                       (typeof parsed.data?.status === 'number' && parsed.data?.status >= 400);
    if (hasErrorFlag && highStatus) {
      return buildUpstreamError(parsed);
    }
  }
  return null;
}

/** 从内层+外层混合构造 UpstreamErrorInfo（内层字段优先） */
function buildUpstreamError(merged: any): UpstreamErrorInfo {
  return {
    code: merged.code,
    message: String(pickErrorMessage(merged) ?? '上游返回业务错误').slice(0, 500),
    trace_id: pickTraceId(merged),
    raw: merged,
  };
}

/**
 * 错误 message 多级提取（错误通道归一，与 mcp.ts rawCode fallback 同类）：
 * 上游常把真实原因藏在内层 data.msg / data.reason / error.message，
 * 只取外层会让 Agent 看到"上游返回业务错误"这种无信息文案，真实原因埋在 raw 里被忽略。
 * 只搬运上游已有字段，不推断业务含义。
 */
function pickErrorMessage(merged: any): string | null {
  // 内层优先：双层响应外层 msg 常是"操作成功"这类壳文案，真实原因在内层
  const candidates = [
    merged.data?.msg,
    merged.data?.message,
    merged.data?.reason,
    merged.data?.data?.msg,
    merged.data?.data?.message,
    merged.msg,
    merged.message,
    merged.error?.message,
    merged.error?.msg,
    merged.reason,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return null;
}

/** 把 JSON-RPC error 归一成 UpstreamErrorInfo（优先取 error.data.code，其次挖 message 里的嵌入 JSON 业务码） */
function normalizeJsonRpcError(error: any): UpstreamErrorInfo {
  const errData = error?.data as Record<string, unknown> | undefined;
  let embedded: any = null;
  if (typeof error?.message === 'string') embedded = extractEmbeddedJson(error.message);
  const embCode = embedded && typeof embedded === 'object' ? (embedded.data?.code ?? embedded.code) : undefined;
  return {
    code: (errData?.code as number | string | undefined) ?? (embCode as number | string | undefined) ?? error?.code,
    message: (error?.message ?? (errData?.message as string | undefined) ?? '上游返回错误') as string,
    trace_id: pickTraceId(error),
    raw: error,
  };
}

/**
 * 把「抛出来的异常」归一成 UpstreamErrorInfo：
 *  - HTTP 非 2xx（UpstreamError 带 status/body）→ 解析 body 里的业务错误 JSON（如 422 + code=102）
 *  - message 里带 `call failed, status: 422, response: {...}` 的异常 → 挖出嵌入 JSON
 * 返回 null 表示不属于可归一的 HTTP/业务错误（超时、取消等继续按异常抛给上层）。
 */
function errorInfoFromThrown(e: any): UpstreamErrorInfo | null {
  if (!e || e?.name === 'AbortError' || e?.name === 'TimeoutError') return null;
  const texts: string[] = [];
  if (e instanceof UpstreamError && typeof e.body === 'string') texts.push(e.body);
  if (typeof e?.message === 'string') texts.push(e.message);
  let parsed: any = null;
  for (const t of texts) {
    parsed = extractEmbeddedJson(t);
    if (parsed && typeof parsed === 'object') break;
  }
  if (parsed && typeof parsed === 'object') {
    // 领星双层错误（外层壳 + 内层真实错误码）优先取内层
    const inner = parsed.data;
    if (parsed.success === false) {
      const info = buildUpstreamError(parsed);
      return { ...info, code: info.code ?? e?.status };
    }
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      if (inner.success === false || (typeof inner.code === 'number' && inner.code !== 1 && inner.code !== 0)) {
        return buildUpstreamError({ ...parsed, ...inner, code: inner.code ?? parsed.code });
      }
    }
    if (typeof parsed.code === 'number' && parsed.code !== 1 && parsed.code !== 0) {
      return buildUpstreamError(parsed);
    }
    if (typeof parsed.code === 'number' || typeof parsed.msg === 'string' || typeof parsed.message === 'string') {
      return { ...buildUpstreamError(parsed), code: parsed.code ?? e?.status };
    }
  }
  if (e instanceof UpstreamError) {
    return {
      code: e.status,
      message: String(e.message || e).slice(0, 500),
      raw: { status: e.status, body: typeof e.body === 'string' ? e.body.slice(0, 1000) : undefined },
    };
  }
  if (typeof e?.message === 'string' && /(call failed|upstream error|HTTP \d{3})/i.test(e.message)) {
    return { message: e.message.slice(0, 500), raw: e.message.slice(0, 1000) };
  }
  return null;
}

// =====================================================
// 注册中心 — 根据 config.adapter 字段路由到对应实现
// =====================================================

const registry: UpstreamAdapter[] = [];

export function registerAdapter(adapter: UpstreamAdapter): void {
  registry.push(adapter);
}

export function getAdapter(config: UpstreamConfig): UpstreamAdapter {
  const a = registry.find((r) => r.canHandle(config));
  if (!a) throw new Error(`未知 adapter 类型: ${config.adapter}`);
  return a;
}

// =====================================================
// Adapter 1: LingxingMetaAdapter — 领星元工具模式
//   上游只暴露 help/search/action 三个 MCP 工具
//   业务工具通过 action(toolId, params) 转发
// =====================================================

class LingxingMetaAdapter implements UpstreamAdapter {
  canHandle(c: UpstreamConfig): boolean { return c.adapter === 'lingxing-meta'; }

  async listTools(config: UpstreamConfig): Promise<StandardTool[]> {
    // 领星元工具模式没有直接暴露 tools/list，只有 help/search/action 三个元工具。
    // 通过 help 分页拉业务工具清单（复用 sync.ts 里的 syncLingxingTools 逻辑）。
    const { getUpstreamClient } = await import('./upstream.js');
    const client = getUpstreamClient(config.url, config.api_key ?? '');
    const tools: StandardTool[] = [];
    let offset = 0;
    const limit = 50;
    while (true) {
      const resp = await client.callTool('help', { offset, limit });
      if (resp?.error) throw new Error(JSON.stringify(resp.error).slice(0, 300));
      const text = resp?.result?.content?.find((c: any) => c?.type === 'text')?.text ?? '';
      let payload: any;
      try { payload = JSON.parse(text); } catch { break; }
      const list = payload?.data?.tools ?? payload?.tools ?? [];
      if (!Array.isArray(list) || list.length === 0) break;
      for (const t of list) {
        if (!t?.toolId) continue;
        tools.push({
          tool_id: t.toolId,
          name: t.name ?? t.toolId,
          description: t.description ?? '',
          tool_type: classifyByName(t.toolId),
        });
      }
      if (list.length < limit) break;
      offset += limit;
    }
    return tools;
  }

  async callTool(
    config: UpstreamConfig,
    toolId: string,
    args: Record<string, unknown>,
    opts?: { signal?: AbortSignal }
  ): Promise<McpCallResult> {
    // 复用现有 UpstreamClient
    const { getUpstreamClient } = await import('./upstream.js');
    const client = getUpstreamClient(config.url, config.api_key ?? '');

    // ===== 参数格式：嵌套 params，这是领星 upstream action 工具的 inputSchema 约定 =====
    // 领星元工具模式下，action 是一个 MCP 工具，它的 inputSchema 定义的是：
    //   { toolId: string, params: object }
    // help/search 是扁平（各自 inputSchema 简单），但 action 是嵌套的——
    // 因为 action 要转发到不定数量的业务工具，业务工具参数统一塞在 params 里。
    // 之前错误地改成扁平 { toolId, ...args }，导致 upstream 报 102 Schema 过期（参数结构不匹配）。
    let resp: any;
    try {
      resp = await client.callTool('action', { toolId, params: args }, 120000, opts?.signal);
    } catch (e: any) {
      if (opts?.signal?.aborted) throw e;
      const info = errorInfoFromThrown(e);
      if (info) {
        console.warn(`[adapter] lingxing action 抛出 HTTP/业务错误已归一: code=${String(info.code)} msg=${info.message.slice(0, 120)}`);
        return { content: [], isError: true, upstreamError: info };
      }
      throw e;
    }

    // ===== 诊断日志：打印上游原始响应结构（仅 GW_DIAG=1 开启，不影响逻辑） =====
    if (GW_DIAG) try {
      const result = resp?.result;
      const contentArr = result?.content;
      const parts: string[] = [];
      parts.push('upstream_response_keys=[' + Object.keys(resp ?? {}).join(',') + ']');
      parts.push('result_keys=[' + (result ? Object.keys(result).join(',') : 'N/A') + ']');
      if (Array.isArray(contentArr)) {
        parts.push('content_parts=' + contentArr.length);
        for (let i = 0; i < contentArr.length; i++) {
          const part = contentArr[i];
          if (part && typeof part === 'object') {
            const keys = Object.keys(part).join(',');
            parts.push('content[' + i + '] keys=[' + keys + ']');
            if (typeof (part as any).text === 'string') {
              const txt = (part as any).text as string;
              parts.push('content[' + i + '].text.length=' + txt.length);
              try {
                const parsed = JSON.parse(txt);
                const arrayLens: string[] = [];
                const walk = (node: unknown, path: string) => {
                  if (Array.isArray(node)) {
                    arrayLens.push(path + '→' + node.length);
                    node.forEach((it, idx) => {
                      if (idx < 2) walk(it, path + '[' + idx + ']');
                    });
                  } else if (node && typeof node === 'object') {
                    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
                      walk(v, path ? path + '.' + k : k);
                    }
                  }
                };
                walk(parsed, '');
                parts.push('content[' + i + '] arrays: ' + arrayLens.join('; '));
              } catch {
                parts.push('content[' + i + '].text 非 JSON');
              }
            }
          }
        }
      } else {
        parts.push('content 不是数组: ' + typeof contentArr);
      }
      parts.push('isError=' + (result?.isError ?? 'N/A'));
      console.log('[gw-diag] upstream raw [' + toolId + '] ' + parts.join(' | '));
    } catch (e) {
      console.log('[gw-diag] upstream raw [' + toolId + '] 诊断异常: ' + String(e));
    }

    if (resp?.error) {
      // 领星把业务错误码（如 102）包在 error.data.code 里，顶层 error.code 是 JSON-RPC 层的 -32000
      // 优先取 data.code（其次挖 message 里的嵌入业务码），让排查时直接看到上游原始码
      return { content: [], isError: true, upstreamError: normalizeJsonRpcError(resp.error) };
    }
    if (!resp?.result?.content) {
      return { content: [], isError: true, upstreamError: { message: '上游无响应' } };
    }
    // ===== 业务错误检测 =====
    // 领星 upstream **从不返回 JSON-RPC error**——所有业务错误（102 Schema 过期、403 权限、空数据）
    // 都包在 result.content[].text 里，isError 永远是 false。
    // 这里必须额外解析 content text JSON，检测 code !== 1 或 success === false。
    const bizErr = detectBizErrorInContent(resp.result.content, 'lingxing-meta');
    if (bizErr) {
      return {
        content: resp.result.content,
        isError: true,
        upstreamError: bizErr,
      };
    }
    return { content: resp.result.content, isError: resp.result.isError, emptyShell: detectEmptyShell(resp.result.content) };
  }

  async probe(config: UpstreamConfig): Promise<boolean> {
    try {
      const { getUpstreamClient } = await import('./upstream.js');
      const client = getUpstreamClient(config.url, config.api_key ?? '');
      await client.ensureInit();
      return true;
    } catch {
      return false;
    }
  }
  extractCost(_contentText: string | null | undefined): number | null {
    // 领星免费版不返回 cost
    return null;
  }
}

/**
 * 空壳检测：解析 content 里的 JSON，判断是否关键字段全 null 但 isError=false
 * 西柚等上游在参数合法但数据确实不存在时，返回 {asin:'xxx', title:null, price:null, ...}
 * 返回：{ warn, isEmpty, effectiveRows } — warn 非空表示疑似空壳
 * 同时统计主数组的有效行数（排除 null/空行），用于 call_logs.effective_rows
 */
export function detectEmptyShell(
  content: Array<{ type: string; text?: string }>
): { warn: string | null; isEmpty: boolean; effectiveRows: number } {
  let effectiveRows = 0;
  try {
    const text = content.find((c) => c.type === 'text')?.text;
    if (!text) return { warn: null, isEmpty: false, effectiveRows };
    // 单次解析复用（原来这里 JSON.parse 两次）
    const parsed = JSON.parse(text);
    // 递归找所有顶级数组，统计总行数
    const countArrays = (o: unknown): void => {
      if (Array.isArray(o)) {
        // 只计有效元素（非 null/undefined/空对象）
        const valid = o.filter((x) => x != null && !(typeof x === 'object' && Object.keys(x).length === 0));
        if (valid.length > 0 && valid.length > effectiveRows) effectiveRows = valid.length;
        for (const item of o) countArrays(item);
      } else if (o && typeof o === 'object') {
        for (const v of Object.values(o as Record<string, unknown>)) countArrays(v);
      }
    };
    countArrays(parsed);
    const candidates: unknown[] = [];
    if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed)) { if (parsed.length > 0) candidates.push(parsed[0]); }
      else {
        candidates.push(parsed);
        if (parsed.data) candidates.push(parsed.data);
        if (Array.isArray(parsed.data) && parsed.data.length > 0) candidates.push(parsed.data[0]);
      }
    }
    for (const cand of candidates) {
      if (!cand || typeof cand !== 'object' || Array.isArray(cand)) continue;
      const obj = cand as Record<string, unknown>;
      const keys = Object.keys(obj).filter((k) => !['asin', 'asins', 'sku', 'keyword', 'seller_id'].includes(k));
      if (keys.length < 3) continue;
      const nullCount = keys.filter((k) => obj[k] === null || obj[k] === undefined || obj[k] === '').length;
      if (nullCount / keys.length >= 0.85) {
        return { warn: `⚠️ 上游返回疑似空壳数据（${nullCount}/${keys.length} 字段为 null）`, isEmpty: true, effectiveRows };
      }
    }
  } catch { /* 非 JSON */ }
  return { warn: null, isEmpty: false, effectiveRows };
}

// =====================================================
// Adapter 2: FlatMcpAdapter — 标准扁平 MCP
//   Sif / 西柚 / 卖家精灵 等直接暴露业务工具
//   initialize → tools/list → tools/call
// =====================================================

class FlatMcpAdapter implements UpstreamAdapter {
  private clients = new Map<string, FlatMcpClient>();

  canHandle(c: UpstreamConfig): boolean { return c.adapter === 'flat-mcp'; }

  async listTools(config: UpstreamConfig, callerName?: string): Promise<StandardTool[]> {
    const client = this.getOrCreateClient(config);
    await client.initialize();
    const raw = await client.listTools(callerName);
    return raw.map((t: any) => ({
      tool_id: t.name,
      exposed_name: t.name,
      name: t.description ? t.description.split(/[,，]/)[0].trim() : t.name,
      description: t.description ?? '',
      input_schema: t.inputSchema ? JSON.stringify(t.inputSchema) : null,
      tool_type: classifyByName(t.name),
    }));
  }

  async callTool(
    config: UpstreamConfig,
    toolId: string,
    args: Record<string, unknown>,
    opts?: { signal?: AbortSignal; callerName?: string }
  ): Promise<McpCallResult> {
    const client = this.getOrCreateClient(config);
    await client.initialize();
    let resp: any;
    try {
      resp = await client.callTool(toolId, args, opts?.signal, opts?.callerName);
    } catch (e: any) {
      if (opts?.signal?.aborted) throw e;
      const info = errorInfoFromThrown(e);
      if (info) return { content: [], isError: true, upstreamError: info };
      throw e;
    }
    if (resp?.error) {
      // 同样优先挖 error.data.code / message 内嵌业务码
      return { content: [], isError: true, upstreamError: normalizeJsonRpcError(resp.error) };
    }
    if (!resp?.result?.content) {
      return { content: [], isError: true, upstreamError: { message: '上游无响应' } };
    }
    // 扁平 MCP 上游也可能把业务错误包在 content 里（和领星同样风格）
    const bizErr = detectBizErrorInContent(resp.result.content, 'flat-mcp');
    if (bizErr) {
      return { content: resp.result.content, isError: true, upstreamError: bizErr };
    }
    const content = resp.result.content;
    // 空壳检测：某些上游返回 isError=false 但关键字段全 null
    // 只写日志，不往响应里插 __gateway_warn —— 评审指出：
    // 这是网关对上游数据的解读，不属于透传职责；空壳日志已在 call_logs 里记录
    const shell = detectEmptyShell(content);
    if (shell.warn) {
      console.warn(`[adapter] ${config.id} call 返回疑似空壳: ${shell.warn}`);
    }
    return { content, isError: resp.result.isError, emptyShell: shell, structuredContent: resp.result.structuredContent };
  }

  async probe(config: UpstreamConfig): Promise<boolean> {
    try {
      const client = this.getOrCreateClient(config);
      await client.initialize();
      return true;
    } catch {
      return false;
    }
  }

  extractCost(contentText: string | null | undefined): number | null {
    if (!contentText) return null;
    try {
      const parsed = JSON.parse(contentText);
      // Sif 顶层可能有 cost_credits / credits / cost 字段
      if (typeof parsed.cost_credits === 'number') return parsed.cost_credits;
      if (typeof parsed.credits === 'number') return parsed.credits;
      if (typeof parsed.cost === 'number') return parsed.cost;
      if (parsed.data) {
        if (typeof parsed.data.cost_credits === 'number') return parsed.data.cost_credits;
        if (typeof parsed.data.credits === 'number') return parsed.data.credits;
      }
    } catch { /* 非 JSON */ }
    return null;
  }

  private getOrCreateClient(config: UpstreamConfig): FlatMcpClient {
    const key = `${config.url}:${config.api_key ?? ''}:${config.headers ?? '{}'}`;
    let c = this.clients.get(key);
    if (!c) {
      // 解析自定义 headers（JSON string → object）
      let customHeaders: Record<string, string> = {};
      if (config.headers) {
        try { customHeaders = JSON.parse(config.headers); } catch { /* ignore */ }
      }
      c = new FlatMcpClient(config.url, config.api_key ?? '', customHeaders);
      this.clients.set(key, c);
    }
    return c;
  }
}

/** 标准扁平 MCP client（HTTP streamable + 可选自定义 headers） */
class FlatMcpClient {
  private initialized = false;
  constructor(
    private url: string,
    private apiKey: string,
    private customHeaders: Record<string, string> = {}
  ) {}

  private async rpc(method: string, params: unknown, timeoutMs = 30000, externalSignal?: AbortSignal, callerName?: string): Promise<any> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params });
    const headers = this.buildHeaders(callerName);
    const resp = await fetch(this.url, {
      method: 'POST',
      headers,
      body,
      signal: withExternalSignal(timeoutMs, externalSignal),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
    const txt = await resp.text();
    // 支持 SSE（NocoDB/西柚这类用 streamable HTTP 会返回 event: + data: 多行）
    // 遍历所有行找最后一个 data: 开头的行（MCP SSE 可能多事件，我们要的是最后一个 JSON-RPC result）
    const lines = txt.split(/\r?\n/);
    let lastDataLine: string | null = null;
    for (const ln of lines) {
      const trimmed = ln.trim();
      if (trimmed.startsWith('data:')) lastDataLine = trimmed.slice(5).trim();
    }
    if (lastDataLine !== null) {
      if (lastDataLine === '[DONE]') throw new Error('SSE done without response');
      return JSON.parse(lastDataLine);
    }
    // 不是 SSE，直接 JSON.parse
    return JSON.parse(txt);
  }

  /**
   * 组装请求 headers：自定义 headers（上游配置）优先，标准 headers 覆盖 Content-Type/Accept，
   * api_key 补 Authorization（除非自定义里已带）。最后做 {caller} 占位符替换。
   *
   * {caller} 占位符：自定义 header 值可写 {"X-Client-Id": "{caller}"}，
   * 每次请求替换为实际调用者标识（mcpAuth 鉴权出的用户名 / admin / 同步时的 gateway），
   * 用于上游按调用者归因（如 amzkzc 的 X-Client-Id）。未传 callerName 时替换为 'gateway'。
   * 客户端缓存 key 用原始 headers 字符串，不受替换影响 —— 同一上游所有调用者共享一个连接。
   */
  private buildHeaders(callerName?: string): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.customHeaders,
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
    };
    if (this.apiKey && !headers['Authorization'] && !headers['authorization']) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    if (Object.values(headers).some((v) => typeof v === 'string' && v.includes('{caller}'))) {
      const resolved = callerName && callerName.trim() ? callerName.trim() : 'gateway';
      for (const k of Object.keys(headers)) {
        const v = headers[k];
        if (typeof v === 'string' && v.includes('{caller}')) headers[k] = v.split('{caller}').join(resolved);
      }
    }
    return headers;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    const resp = await this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'lxtp-mcp', version: '1.0.0' },
    });
    if (resp.error) throw new Error(`init error: ${resp.error.message}`);
    this.initialized = true;
  }

  async listTools(callerName?: string): Promise<any[]> {
    const resp = await this.rpc('tools/list', {}, 30000, undefined, callerName);
    if (resp.error) throw new Error(`listTools error: ${resp.error.message}`);
    return resp.result?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, callerName?: string): Promise<any> {
    // 不在这里抛错：把 JSON-RPC error 原样返回，交给 adapter 归一化（保留 code/traceId）
    return this.rpc('tools/call', { name, arguments: args }, 30000, signal, callerName);
  }
}

// 注册
registerAdapter(new LingxingMetaAdapter());
registerAdapter(new FlatMcpAdapter());
