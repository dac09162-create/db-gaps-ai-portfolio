import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 4173);

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

const MARKET_INDICATORS = [
  { symbol: "^KS11", name: "KOSPI" },
  { symbol: "^GSPC", name: "S&P 500" },
  { symbol: "^IXIC", name: "NASDAQ" },
  { symbol: "^SOX", name: "PHLX Semiconductor" },
  { symbol: "^N225", name: "Nikkei 225" },
  { symbol: "KRW=X", name: "USD/KRW" },
  { symbol: "JPY=X", name: "USD/JPY" },
  { symbol: "CL=F", name: "WTI Oil" },
  { symbol: "GC=F", name: "Gold" },
  { symbol: "SI=F", name: "Silver" },
  { symbol: "EEM", name: "Emerging Markets ETF" }
];
const AI_REVIEW_MAX_TOKENS = 7000;

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 2_000_000) {
        req.destroy();
        reject(new Error("요청이 너무 큽니다."));
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

async function fetchYahooSymbol(symbol, label = symbol) {
  const urlSymbol = encodeURIComponent(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${urlSymbol}?range=5d&interval=1d`;
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 DB-GAPS-Portfolio/1.0"
    }
  });

  if (!response.ok) {
    throw new Error(`시세 조회 실패: ${response.status}`);
  }

  const data = await response.json();
  const result = data?.chart?.result?.[0];
  const meta = result?.meta;
  if (!meta?.regularMarketPrice) {
    throw new Error(data?.chart?.error?.description || "시세가 없습니다.");
  }

  const quote = result?.indicators?.quote?.[0] || {};
  const closes = (quote.close || []).filter(value => typeof value === "number");
  const price = Number(meta.regularMarketPrice);
  const previousClose =
    closes.length >= 2
      ? closes.at(-2)
      : meta.regularMarketPreviousClose ||
        meta.chartPreviousClose ||
        closes.at(-1) ||
        price;
  const change = price - Number(previousClose);
  const changePct = previousClose ? (change / Number(previousClose)) * 100 : 0;

  return {
    code: symbol,
    symbol,
    name: label || meta.longName || meta.shortName || symbol,
    price,
    previousClose: Number(previousClose),
    change,
    changePct,
    currency: meta.currency || "KRW",
    marketTime: meta.regularMarketTime
      ? new Date(meta.regularMarketTime * 1000).toISOString()
      : new Date().toISOString(),
    source: "Yahoo Finance"
  };
}

async function fetchYahooPrice(code) {
  const cleanCode = String(code || "").replace(/[^0-9]/g, "");
  if (!cleanCode) throw new Error("종목코드가 비어 있습니다.");
  return {
    ...(await fetchYahooSymbol(`${cleanCode}.KS`)),
    code: cleanCode
  };
}

async function handlePrices(req, res, url) {
  const codes = (url.searchParams.get("codes") || "")
    .split(",")
    .map(code => code.trim())
    .filter(Boolean)
    .slice(0, 80);

  if (!codes.length) {
    sendJson(res, 400, { error: "종목코드가 필요합니다." });
    return;
  }

  const results = await Promise.allSettled(codes.map(fetchYahooPrice));
  const prices = {};
  const errors = [];

  results.forEach((result, index) => {
    const code = codes[index].replace(/[^0-9]/g, "");
    if (result.status === "fulfilled") {
      prices[code] = result.value;
    } else {
      errors.push({ code, message: result.reason?.message || "조회 실패" });
    }
  });

  sendJson(res, 200, {
    prices,
    errors,
    fetchedAt: new Date().toISOString()
  });
}

async function handleMarket(req, res) {
  const results = await Promise.allSettled(
    MARKET_INDICATORS.map(item => fetchYahooSymbol(item.symbol, item.name))
  );
  const indicators = [];
  const errors = [];

  results.forEach((result, index) => {
    const item = MARKET_INDICATORS[index];
    if (result.status === "fulfilled") {
      indicators.push({ ...result.value, name: item.name });
    } else {
      errors.push({ symbol: item.symbol, name: item.name, message: result.reason?.message || "조회 실패" });
    }
  });

  sendJson(res, 200, {
    indicators,
    errors,
    fetchedAt: new Date().toISOString()
  });
}

function extractResponseText(data) {
  if (typeof data?.output_text === "string") return data.output_text;
  const parts = [];
  for (const item of data?.output || []) {
    for (const content of item?.content || []) {
      if (content?.text) parts.push(content.text);
    }
  }
  return parts.join("\n").trim();
}

function extractAnthropicText(data) {
  return (data?.content || [])
    .filter(item => item?.type === "text" && item.text)
    .map(item => item.text)
    .join("\n")
    .trim();
}

function extractGeminiText(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts
    .map(part => part.text || "")
    .filter(Boolean)
    .join("\n")
    .trim();
}

async function handleAiReview(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch {
    sendJson(res, 400, { error: "요청 내용을 읽을 수 없습니다." });
    return;
  }

  const requestedProvider =
    payload.provider || (String(payload.apiKey || "").startsWith("sk-ant-") ? "anthropic" : "openai");
  const provider = ["anthropic", "gemini", "google"].includes(requestedProvider)
    ? requestedProvider === "google"
      ? "gemini"
      : requestedProvider
    : "openai";
  const apiKey =
    provider === "anthropic"
      ? process.env.ANTHROPIC_API_KEY || payload.apiKey
      : provider === "gemini"
        ? process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || payload.apiKey
      : process.env.OPENAI_API_KEY || payload.apiKey;
  if (!apiKey) {
    sendJson(res, 200, {
      mode: "local",
      message: "API 키가 없어 앱의 로컬 검토 엔진을 사용합니다."
    });
    return;
  }

  const model =
    payload.model ||
    (provider === "anthropic"
      ? process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514"
      : provider === "gemini"
        ? process.env.GEMINI_MODEL || "gemini-3.5-flash"
      : process.env.OPENAI_MODEL || "gpt-4.1-mini");
  const reviewPayload = {
    date: payload.date,
    capital: payload.capital,
    portfolio: payload.portfolio,
    limits: payload.limits,
    prices: payload.prices,
    market: payload.market,
    etfUniverse: payload.etfUniverse,
    macroNotes: payload.macroNotes,
    strategy: payload.strategy
  };
  const systemPrompt =
    "너는 한국 ETF 투자대회용 포트폴리오 검토 보조자다. 자동 주문은 하지 않고, 사용자가 직접 주문하기 전 검토할 수 있는 보수적 추천만 제공한다. 종목별/자산군별 한도 위반을 가장 먼저 확인하고, 투자계획서의 AI·반도체 중심 분산 전략과 현금 대응 원칙을 따른다. ETF universe는 후보 탐색용으로 훑되, 결과에는 행동 가능한 소수 후보만 제시한다. 채권/금리형 ETF는 신규 추천하지 말고, 사용자가 이미 보유했거나 계획에 넣은 종목이 있을 때만 상태 점검 대상으로 다룬다. 한국어로 간결하지만 판단 근거는 분명하게 답한다.";
  const userPrompt =
    "아래 JSON을 바탕으로 오늘의 투자 검토를 작성해줘.\n\n반드시 포함할 내용:\n1. 시장/매크로 요약: KOSPI, 미국 지수, 반도체 지수, 환율, 원자재 흐름을 보고 위험선호/방어 필요성을 판단\n2. 현재 포트폴리오 점검: 손익, 현금, 목표비중 괴리, 대회 한도 위반 여부\n3. GAPS ETF 전체 목록 검토: 전체 ETF universe를 훑고 오늘 확대 후보, 축소/보류 후보, 관망 후보를 골라줘\n4. 비중 조정안: 각 추천 ETF별로 +몇 %p, -몇 %p 또는 유지인지 제시. 단 대회 한도를 넘기지 말 것\n5. 실행 메모: 실제 주문 전 확인할 것과 분할매수/분할매도 여부\n\n형식은 요약, 시장 판단, 포트폴리오 판단, 확대 후보, 축소/보류 후보, 권장 비중 조정, 주의 리스크, 한도 점검 순서로 작성해줘.\n\n" +
    "출력 규칙:\n- 긴 보고서 제목이나 면책 문구로 시작하지 말고 바로 요약부터 시작.\n- 확대 후보는 최대 3개, 축소/보류 후보는 최대 3개, 관망 후보는 최대 3개만 제시.\n- 채권/금리형 ETF는 신규 추천하지 말고 보유/계획 종목만 한 줄로 상태 점검.\n- 전체 ETF를 나열하지 말고, 선별 이유만 제시.\n- 마지막 문장은 반드시 '주문 전 대회 한도와 실제 호가를 다시 확인하세요.'로 끝낼 것.\n\n" +
    JSON.stringify(reviewPayload, null, 2);

  try {
    if (provider === "anthropic") {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model,
          max_tokens: AI_REVIEW_MAX_TOKENS,
          temperature: 0.3,
          system: systemPrompt,
          messages: [{ role: "user", content: userPrompt }]
        })
      });

      const data = await response.json();
      if (!response.ok) {
        sendJson(res, response.status, {
          error: data?.error?.message || "Claude 검토 요청에 실패했습니다."
        });
        return;
      }

      sendJson(res, 200, {
        mode: "ai",
        provider,
        model,
        text: extractAnthropicText(data),
        stopReason: data?.stop_reason,
        createdAt: new Date().toISOString()
      });
      return;
    }

    if (provider === "gemini") {
      const geminiModel = String(model).replace(/^models\//, "");
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`,
        {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: systemPrompt }]
            },
            contents: [
              {
                role: "user",
                parts: [{ text: userPrompt }]
              }
            ],
            generationConfig: {
              temperature: 0.3,
              maxOutputTokens: AI_REVIEW_MAX_TOKENS
            }
          })
        }
      );

      const data = await response.json();
      if (!response.ok) {
        sendJson(res, response.status, {
          error: data?.error?.message || "Gemini 검토 요청에 실패했습니다."
        });
        return;
      }

      sendJson(res, 200, {
        mode: "ai",
        provider,
        model: geminiModel,
        text: extractGeminiText(data),
        stopReason: data?.candidates?.[0]?.finishReason,
        createdAt: new Date().toISOString()
      });
      return;
    }

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        input: [
          {
            role: "system",
            content: systemPrompt
          },
          {
            role: "user",
            content: userPrompt
          }
        ],
        temperature: 0.3,
        max_output_tokens: AI_REVIEW_MAX_TOKENS
      })
    });

    const data = await response.json();
    if (!response.ok) {
      sendJson(res, response.status, {
        error: data?.error?.message || "AI 검토 요청에 실패했습니다."
      });
      return;
    }

    sendJson(res, 200, {
      mode: "ai",
      provider,
      model,
      text: extractResponseText(data),
      stopReason: data?.status || data?.incomplete_details?.reason,
      createdAt: new Date().toISOString()
    });
  } catch (error) {
    sendJson(res, 500, {
      error: error?.message || "AI 검토 중 오류가 발생했습니다."
    });
  }
}

async function handleStatic(req, res, url) {
  const rawPath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const safePath = normalize(rawPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(__dirname, safePath);

  if (!filePath.startsWith(__dirname) || !existsSync(filePath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const body = await readFile(filePath);
  res.writeHead(200, {
    "Content-Type": mime[extname(filePath)] || "application/octet-stream",
    "Cache-Control": extname(filePath) === ".html" ? "no-store" : "max-age=60"
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (req.method === "GET" && url.pathname === "/api/prices") {
      await handlePrices(req, res, url);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/market") {
      await handleMarket(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/ai-review") {
      await handleAiReview(req, res);
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      await handleStatic(req, res, url);
      return;
    }

    sendJson(res, 405, { error: "지원하지 않는 요청입니다." });
  } catch (error) {
    sendJson(res, 500, { error: error?.message || "서버 오류" });
  }
});

server.listen(PORT, () => {
  console.log(`DB GAPS app running at http://localhost:${PORT}`);
});
