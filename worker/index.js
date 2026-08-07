// Cloudflare Worker：Agnes AI 全模态代理（chat / images / videos 通用）
// 作用：
//   1) 隐藏 Agnes API Key —— Key 存在 Worker 的「机密变量」里，任何调用方永远拿不到
//   2) 解决 CORS —— 浏览器直连 apihub.agnes-ai.com 常被跨域拦截，Worker 回程加 CORS 头即可放行
//   3) 可选防盗刷 —— 配置 ALLOWED_ORIGIN 后，只有你的站点域名能调，别人白嫖不了免费 RPM 额度
//   4) 路径透传 —— 任何 /v1/* 请求原样转发到 apihub.agnes-ai.com 对应路径，
//      chat/completions、images/generations、videos(异步提交)、videos/{task_id}(轮询) 全支持
//
// 部署步骤见同目录 DEPLOY-WORKER.md

const AGNES_BASE = 'https://apihub.agnes-ai.com';

function corsHeaders(origin) {
  // 有 Origin 就反射回去（更稳），否则放行全部
  const allow = origin && origin !== 'null' ? origin : '*';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');

    // 1) 预检（CORS preflight）
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }

    // 2) 可选：来源校验（防滥用）。无 Origin 的服务器/脚本直连（curl/本地脚本）一律放行
    const allowed = env.ALLOWED_ORIGIN;
    if (allowed) {
      const isBrowser = origin && origin !== 'null';
      const ok = !isBrowser
        || origin === allowed
        || origin.startsWith('http://localhost')
        || origin.startsWith('http://127.0.0.1');
      if (!ok) return json({ error: 'Origin not allowed' }, 403);
    }

    // 3) 只代理 Agnes 的 /v1/* 路径
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/v1/')) {
      return json({ error: 'Only /v1/* Agnes endpoints are proxied' }, 404);
    }

    // 4) 透传到 apihub.agnes-ai.com 的相同路径 + 查询串，注入 Key
    const upstreamUrl = AGNES_BASE + url.pathname + url.search;
    const upstreamReq = new Request(upstreamUrl, request); // 复制 method/headers/body
    upstreamReq.headers.set('Authorization', 'Bearer ' + env.AGNES_API_KEY);
    // 透传时去掉浏览器可能带的不相关头，避免上游报错
    upstreamReq.headers.delete('Origin');
    upstreamReq.headers.delete('Host');

    const upstream = await fetch(upstreamReq);
    const respHeaders = {
      'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
      ...corsHeaders(origin),
    };
    const text = await upstream.text();
    return new Response(text, { status: upstream.status, headers: respHeaders });
  },
};
