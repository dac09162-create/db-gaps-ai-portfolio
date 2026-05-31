const STORAGE_KEY = "db-gaps-portfolio-v1";
const REVIEWS_KEY = "db-gaps-reviews-v1";
const todayKey = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });

const CATEGORY_CAPS = {
  "국내주식_지수": 30,
  "국내주식_섹터": 15,
  "해외주식_지수": 30,
  "해외주식_섹터": 10,
  "FX 및 원자재": 20,
  "국내채권_종합": 50,
  "국내채권_회사채": 30,
  "해외채권_종합": 50,
  "해외채권_회사채": 30,
  "금리연계형/초단기채권": 50
};

const ASSET_CAPS = {
  위험: 70,
  안전: 100
};

const state = {
  etfs: [],
  plan: null,
  prices: {},
  market: [],
  marketErrors: [],
  priceErrors: [],
  trades: [],
  reviews: [],
  activeTab: "dashboard",
  totalCapital: 100000000,
  selectedCode: "069500",
  search: "",
  apiKey: "",
  aiProvider: "anthropic",
  aiModel: "claude-sonnet-4-20250514",
  macroNotes: "",
  autoDailyReview: true,
  lastPriceFetch: "",
  lastMarketFetch: "",
  busy: false,
  toast: ""
};

const $ = selector => document.querySelector(selector);
const app = $("#app");

function defaultModel(provider) {
  if (provider === "anthropic") return "claude-sonnet-4-20250514";
  if (provider === "gemini") return "gemini-3.5-flash";
  return "gpt-4.1-mini";
}

function providerName(provider) {
  if (provider === "anthropic") return "Claude";
  if (provider === "gemini") return "Google Gemini";
  return "OpenAI";
}

function keyPlaceholder(provider) {
  if (provider === "anthropic") return "sk-ant-...";
  if (provider === "gemini") return "AIza...";
  return "sk-...";
}

function normalizeCategory(value = "") {
  return String(value)
    .replace("국내주식지수", "국내주식_지수")
    .replace("국내주식섹터", "국내주식_섹터")
    .replace("해외주식지수", "해외주식_지수")
    .replace("해외주식섹터", "해외주식_섹터")
    .replace("국내채권종합", "국내채권_종합")
    .replace("국내채권회사채", "국내채권_회사채")
    .replace("해외채권종합", "해외채권_종합")
    .replace("해외채권회사채", "해외채권_회사채")
    .trim();
}

function formatWon(value, compact = false) {
  const number = Number(value || 0);
  if (compact && Math.abs(number) >= 100000000) {
    return `${(number / 100000000).toLocaleString("ko-KR", {
      maximumFractionDigits: 1
    })}억`;
  }
  return `${Math.round(number).toLocaleString("ko-KR")}원`;
}

function formatNumber(value, digits = 0) {
  return Number(value || 0).toLocaleString("ko-KR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

function formatPct(value, digits = 1) {
  return `${Number(value || 0).toLocaleString("ko-KR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  })}%`;
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function classForNumber(value) {
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "";
}

function isBondEtf(etf = {}) {
  const text = `${etf.assetType || ""} ${etf.category || ""} ${etf.name || ""} ${etf.index || ""}`;
  return /채권|금리|단기|회사채|국고|통안|머니마켓|MMF/i.test(text);
}

function getEtf(code) {
  return state.etfs.find(item => item.code === code);
}

function getPrice(code) {
  return state.prices[code]?.price;
}

function saveState() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      trades: state.trades,
      totalCapital: state.totalCapital,
      apiKey: state.apiKey,
      aiProvider: state.aiProvider,
      aiModel: state.aiModel,
      macroNotes: state.macroNotes,
      autoDailyReview: state.autoDailyReview
    })
  );
  localStorage.setItem(REVIEWS_KEY, JSON.stringify(state.reviews));
}

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    state.trades = saved.trades || [];
    state.totalCapital = saved.totalCapital || state.totalCapital;
    state.apiKey = saved.apiKey || "";
    state.aiProvider =
      saved.aiProvider || (String(saved.apiKey || "").startsWith("sk-ant-") ? "anthropic" : "anthropic");
    state.aiModel = saved.aiModel || defaultModel(state.aiProvider);
    state.macroNotes = saved.macroNotes || "";
    state.autoDailyReview = saved.autoDailyReview ?? true;
    state.reviews = JSON.parse(localStorage.getItem(REVIEWS_KEY) || "[]");
  } catch {
    state.reviews = [];
  }
}

function enrichPlan() {
  const rows = state.plan.planRows.map(row => {
    const etf = row.code ? getEtf(row.code) : null;
    return {
      ...row,
      name: row.name,
      category: normalizeCategory(etf?.category || row.category),
      assetType: etf?.assetType || (row.code ? "위험" : "현금")
    };
  });

  const planTotal = rows.reduce((sum, row) => sum + Number(row.targetWeight || 0), 0);
  if (planTotal < 99.9) {
    rows.push({
      name: "미배분 대기자금",
      code: "",
      targetWeight: 100 - planTotal,
      category: "현금",
      assetType: "현금",
      derived: true
    });
  }

  state.plan.enrichedRows = rows;
}

function groupedPortfolio() {
  const byCode = new Map();
  for (const trade of state.trades) {
    const qty = Number(trade.qty || 0);
    const price = Number(trade.price || 0);
    if (!trade.code || qty <= 0 || price <= 0) continue;

    const current = byCode.get(trade.code) || {
      code: trade.code,
      qty: 0,
      invested: 0,
      rows: []
    };
    current.qty += qty;
    current.invested += qty * price;
    current.rows.push(trade);
    byCode.set(trade.code, current);
  }

  return [...byCode.values()].map(position => {
    const etf = getEtf(position.code) || {};
    const currentPrice = getPrice(position.code) || position.invested / position.qty;
    const currentValue = currentPrice * position.qty;
    const pnl = currentValue - position.invested;
    return {
      ...position,
      name: etf.name || position.code,
      category: normalizeCategory(etf.category || ""),
      assetType: etf.assetType || "위험",
      avgPrice: position.invested / position.qty,
      currentPrice,
      currentValue,
      pnl,
      returnPct: position.invested ? (pnl / position.invested) * 100 : 0,
      weight: state.totalCapital ? (currentValue / state.totalCapital) * 100 : 0,
      dayChangePct: state.prices[position.code]?.changePct || 0
    };
  });
}

function portfolioSummary() {
  const positions = groupedPortfolio();
  const invested = positions.reduce((sum, row) => sum + row.invested, 0);
  const currentValue = positions.reduce((sum, row) => sum + row.currentValue, 0);
  const pnl = currentValue - invested;
  const cashByCost = state.totalCapital - invested;
  const accountValue = cashByCost + currentValue;
  const totalReturn = invested ? (pnl / invested) * 100 : 0;

  const category = {};
  const asset = {};
  for (const row of positions) {
    category[row.category] = (category[row.category] || 0) + row.currentValue;
    asset[row.assetType] = (asset[row.assetType] || 0) + row.currentValue;
  }

  return {
    positions,
    invested,
    currentValue,
    pnl,
    cashByCost,
    accountValue,
    totalReturn,
    category,
    asset
  };
}

function limitRows(summary) {
  const rows = [];
  for (const [assetType, cap] of Object.entries(ASSET_CAPS)) {
    const value = summary.asset[assetType] || 0;
    const weight = state.totalCapital ? (value / state.totalCapital) * 100 : 0;
    rows.push({
      name: `${assetType}자산`,
      cap,
      weight,
      level: weight > cap ? "danger" : weight > cap * 0.9 ? "warn" : "ok"
    });
  }

  for (const [category, cap] of Object.entries(CATEGORY_CAPS)) {
    const value = summary.category[category] || 0;
    const weight = state.totalCapital ? (value / state.totalCapital) * 100 : 0;
    rows.push({
      name: category,
      cap,
      weight,
      level: weight > cap ? "danger" : weight > cap * 0.9 ? "warn" : "ok"
    });
  }
  return rows;
}

function targetRows(summary) {
  const positionByCode = new Map(summary.positions.map(row => [row.code, row]));
  return state.plan.enrichedRows.map(row => {
    const position = row.code ? positionByCode.get(row.code) : null;
    const currentWeight = row.code
      ? position?.weight || 0
      : row.category === "현금"
        ? Math.max(0, (summary.cashByCost / state.totalCapital) * 100)
        : 0;
    const deviation = currentWeight - row.targetWeight;
    return {
      ...row,
      currentWeight,
      deviation,
      cap: CATEGORY_CAPS[row.category] || null
    };
  });
}

function plannedOrders(summary) {
  return state.plan.enrichedRows
    .filter(row => row.code)
    .map(row => {
      const targetAmount = (state.totalCapital * row.targetWeight) / 100;
      const price = getPrice(row.code);
      const qty = price ? Math.floor(targetAmount / price) : 0;
      return {
        ...row,
        price,
        targetAmount,
        qty,
        orderAmount: qty * (price || 0),
        currentWeight:
          summary.positions.find(position => position.code === row.code)?.weight || 0
      };
    });
}

function renderKpis(summary) {
  return `
    <section class="grid kpis">
      <div class="panel kpi">
        <div class="label">현재 평가액</div>
        <div class="value">${formatWon(summary.accountValue, true)}</div>
        <div class="sub">투자 ${formatWon(summary.currentValue, true)} · 현금 ${formatWon(summary.cashByCost, true)}</div>
      </div>
      <div class="panel kpi">
        <div class="label">총 손익</div>
        <div class="value ${classForNumber(summary.pnl)}">${formatWon(summary.pnl, true)}</div>
        <div class="sub">${formatPct(summary.totalReturn)} · 매수원금 기준</div>
      </div>
      <div class="panel kpi">
        <div class="label">위험자산 비중</div>
        <div class="value">${formatPct(((summary.asset["위험"] || 0) / state.totalCapital) * 100)}</div>
        <div class="sub">상한 70%</div>
      </div>
      <div class="panel kpi">
        <div class="label">계획서 편입률</div>
        <div class="value">${formatPct(state.plan.enrichedRows.reduce((sum, row) => sum + row.targetWeight, 0))}</div>
        <div class="sub">명시 비중과 미배분 대기자금 포함</div>
      </div>
    </section>
  `;
}

function renderLimitPanel(summary) {
  const rows = limitRows(summary);
  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>한도 점검</h2>
          <p>대회 규칙 기준 비중</p>
        </div>
        <div class="chip-row">
          ${rows.some(row => row.level === "danger") ? '<span class="chip danger">초과 있음</span>' : '<span class="chip">정상</span>'}
        </div>
      </div>
      <div class="panel-body">
        <div class="bar-list">
          ${rows
            .map(row => {
              const width = row.cap ? Math.min(100, (row.weight / row.cap) * 100) : 0;
              return `
                <div class="bar-row">
                  <div class="bar-meta">
                    <strong>${escapeHtml(row.name)}</strong>
                    <span>${formatPct(row.weight)} / ${formatPct(row.cap, 0)}</span>
                  </div>
                  <div class="bar ${row.level}" style="--w:${width}%"><span></span></div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    </section>
  `;
}

function renderTargetTable(summary) {
  const rows = targetRows(summary);
  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>투자계획서 기준</h2>
          <p>목표 비중 대비 현재 비중</p>
        </div>
      </div>
      <div class="panel-body table-wrap">
        <table>
          <thead>
            <tr>
              <th>자산</th>
              <th>분류</th>
              <th class="number">목표</th>
              <th class="number">현재</th>
              <th class="number">차이</th>
              <th>상태</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(row => {
                const abs = Math.abs(row.deviation);
                const status = abs >= 5 ? "리밸런싱" : abs >= 3 ? "관찰" : "유지";
                const chipClass = abs >= 5 ? "danger" : abs >= 3 ? "warn" : "";
                return `
                  <tr>
                    <td>${escapeHtml(row.name)}</td>
                    <td>${escapeHtml(row.category)}</td>
                    <td class="number">${formatPct(row.targetWeight)}</td>
                    <td class="number">${formatPct(row.currentWeight)}</td>
                    <td class="number ${classForNumber(row.deviation)}">${row.deviation >= 0 ? "+" : ""}${formatPct(row.deviation)}</td>
                    <td><span class="chip ${chipClass}">${status}</span></td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderPositions(summary) {
  if (!summary.positions.length) {
    return `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2>보유 현황</h2>
            <p>매매 기록 기준</p>
          </div>
        </div>
        <div class="panel-body">
          <div class="empty">아직 입력된 매수 기록이 없습니다.</div>
        </div>
      </section>
    `;
  }

  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>보유 현황</h2>
          <p>현재가 반영 손익</p>
        </div>
      </div>
      <div class="panel-body table-wrap">
        <table>
          <thead>
            <tr>
              <th>ETF</th>
              <th class="number">수량</th>
              <th class="number">평균단가</th>
              <th class="number">현재가</th>
              <th class="number">평가금액</th>
              <th class="number">수익률</th>
              <th class="number">비중</th>
            </tr>
          </thead>
          <tbody>
            ${summary.positions
              .map(row => `
                <tr>
                  <td>
                    <strong>${escapeHtml(row.name)}</strong>
                    <div class="muted">${row.code} · ${escapeHtml(row.category)}</div>
                  </td>
                  <td class="number">${formatNumber(row.qty)}</td>
                  <td class="number">${formatWon(row.avgPrice)}</td>
                  <td class="number">${formatWon(row.currentPrice)}</td>
                  <td class="number">${formatWon(row.currentValue)}</td>
                  <td class="number ${classForNumber(row.returnPct)}">${formatPct(row.returnPct)}</td>
                  <td class="number">${formatPct(row.weight)}</td>
                </tr>
              `)
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderOrderDraft(summary) {
  const orders = plannedOrders(summary);
  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>계획서 매수 초안</h2>
          <p>현재 총자금 기준 수량 계산</p>
        </div>
      </div>
      <div class="panel-body table-wrap">
        <table>
          <thead>
            <tr>
              <th>ETF</th>
              <th class="number">목표금액</th>
              <th class="number">현재가</th>
              <th class="number">계산수량</th>
              <th class="number">주문금액</th>
            </tr>
          </thead>
          <tbody>
            ${orders
              .map(row => `
                <tr>
                  <td><strong>${escapeHtml(row.name)}</strong><div class="muted">${row.code}</div></td>
                  <td class="number">${formatWon(row.targetAmount)}</td>
                  <td class="number">${row.price ? formatWon(row.price) : "-"}</td>
                  <td class="number">${row.qty ? formatNumber(row.qty) : "-"}</td>
                  <td class="number">${row.orderAmount ? formatWon(row.orderAmount) : "-"}</td>
                </tr>
              `)
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderMarketPanel() {
  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>시장 지표</h2>
          <p>AI 검토에 함께 반영</p>
        </div>
      </div>
      <div class="panel-body ${state.market.length ? "table-wrap" : ""}">
        ${
          state.market.length
            ? `
              <table>
                <thead>
                  <tr>
                    <th>지표</th>
                    <th class="number">현재</th>
                    <th class="number">변동</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.market
                    .map(item => `
                      <tr>
                        <td><strong>${escapeHtml(item.name)}</strong><div class="muted">${escapeHtml(item.symbol)}</div></td>
                        <td class="number">${formatNumber(item.price, item.currency === "KRW" ? 0 : 2)}</td>
                        <td class="number ${classForNumber(item.changePct)}">${item.changePct >= 0 ? "+" : ""}${formatPct(item.changePct, 2)}</td>
                      </tr>
                    `)
                    .join("")}
                </tbody>
              </table>`
            : '<div class="empty">시장 지표를 불러오는 중입니다.</div>'
        }
      </div>
    </section>
  `;
}

function renderDashboard() {
  const summary = portfolioSummary();
  return `
    ${renderKpis(summary)}
    <section class="grid main">
      <div class="grid">
        ${renderPositions(summary)}
        ${renderTargetTable(summary)}
      </div>
      <div class="grid">
        ${renderLimitPanel(summary)}
        ${renderMarketPanel()}
        ${renderOrderDraft(summary)}
      </div>
    </section>
  `;
}

function renderTradeForm() {
  const selected = getEtf(state.selectedCode);
  const price = getPrice(state.selectedCode);
  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>매수 입력</h2>
          <p>${selected ? `${selected.name} · 현재가 ${price ? formatWon(price) : "조회 전"}` : "종목 선택"}</p>
        </div>
      </div>
      <div class="panel-body">
        <form class="form-grid" id="trade-form">
          <div class="field wide">
            <label for="trade-code">ETF</label>
            <select id="trade-code" name="code">
              ${state.etfs
                .map(etf => `<option value="${etf.code}" ${etf.code === state.selectedCode ? "selected" : ""}>${etf.code} · ${escapeHtml(etf.name)}</option>`)
                .join("")}
            </select>
          </div>
          <div class="field">
            <label for="trade-date">매수일</label>
            <input id="trade-date" name="date" type="date" value="${todayKey()}" />
          </div>
          <div class="field">
            <label for="trade-price">매수가</label>
            <input id="trade-price" name="price" inputmode="numeric" type="number" min="0" step="1" value="${price ? Math.round(price) : ""}" />
          </div>
          <div class="field">
            <label for="trade-qty">수량</label>
            <input id="trade-qty" name="qty" inputmode="numeric" type="number" min="1" step="1" />
          </div>
          <div class="field wide">
            <label for="trade-note">메모</label>
            <input id="trade-note" name="note" placeholder="예: 계획서 초기 편입" />
          </div>
          <button class="btn primary" type="submit"><i data-lucide="plus"></i>추가</button>
        </form>
      </div>
    </section>
  `;
}

function renderTrades() {
  const tradeRows = [...state.trades].sort((a, b) => b.date.localeCompare(a.date));
  return `
    <div class="grid">
      ${renderTradeForm()}
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2>매매 기록</h2>
            <p>매수가·수량·총액</p>
          </div>
        </div>
        <div class="panel-body ${tradeRows.length ? "table-wrap" : ""}">
          ${
            tradeRows.length
              ? `
                <table>
                  <thead>
                    <tr>
                      <th>날짜</th>
                      <th>ETF</th>
                      <th class="number">매수가</th>
                      <th class="number">수량</th>
                      <th class="number">총액</th>
                      <th>메모</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${tradeRows
                      .map(trade => {
                        const etf = getEtf(trade.code) || {};
                        return `
                          <tr>
                            <td>${trade.date}</td>
                            <td><strong>${escapeHtml(etf.name || trade.code)}</strong><div class="muted">${trade.code}</div></td>
                            <td class="number">${formatWon(trade.price)}</td>
                            <td class="number">${formatNumber(trade.qty)}</td>
                            <td class="number">${formatWon(trade.price * trade.qty)}</td>
                            <td>${escapeHtml(trade.note || "")}</td>
                            <td class="number"><button class="btn icon-only danger" data-delete-trade="${trade.id}" title="삭제"><i data-lucide="trash-2"></i></button></td>
                          </tr>
                        `;
                      })
                      .join("")}
                  </tbody>
                </table>`
              : '<div class="empty">입력된 매매 기록이 없습니다.</div>'
          }
        </div>
      </section>
    </div>
  `;
}

function renderEtfList() {
  const term = state.search.trim().toLowerCase();
  const rows = state.etfs
    .filter(etf => {
      if (!term) return true;
      return [etf.code, etf.name, etf.category, etf.index].some(value =>
        String(value).toLowerCase().includes(term)
      );
    })
    .slice(0, 120);

  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>GAPS ETF 목록</h2>
          <p>${state.etfs.length}개 종목 · 상위 120개 표시</p>
        </div>
      </div>
      <div class="panel-body">
        <div class="search-line">
          <input id="etf-search" value="${escapeHtml(state.search)}" placeholder="종목명, 코드, 분류 검색" />
          <button class="btn" id="clear-search"><i data-lucide="x"></i>초기화</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>코드</th>
                <th>ETF명</th>
                <th>자산</th>
                <th>세부자산</th>
                <th class="number">현재가</th>
                <th class="number">AUM</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(etf => `
                  <tr>
                    <td>${etf.code}</td>
                    <td><strong>${escapeHtml(etf.name)}</strong><div class="muted">${escapeHtml(etf.index)}</div></td>
                    <td>${escapeHtml(etf.assetType)}</td>
                    <td>${escapeHtml(etf.category)}</td>
                    <td class="number">${getPrice(etf.code) ? formatWon(getPrice(etf.code)) : "-"}</td>
                    <td class="number">${etf.aum ? `${formatNumber(etf.aum, 0)}억` : "-"}</td>
                  </tr>
                `)
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;
}

function markdownish(text = "") {
  return escapeHtml(text)
    .replace(/^#{1,4}\s*(.+)$/gm, "<strong>$1</strong>")
    .replace(/\n{2,}/g, "</p><p>")
    .replace(/\n/g, "<br>")
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
}

function generateLocalReview() {
  const summary = portfolioSummary();
  const targets = targetRows(summary);
  const limits = limitRows(summary);
  const breaches = limits.filter(row => row.level === "danger");
  const warnings = limits.filter(row => row.level === "warn");
  const actions = [];

  if (!summary.positions.length) {
    actions.push("계획서의 초기 비중을 기준으로 먼저 분할 편입하고, 매수 후 실제 단가와 수량을 입력하세요.");
  }

  for (const breach of breaches) {
    actions.push(`${breach.name} 비중이 ${formatPct(breach.weight)}로 상한 ${formatPct(breach.cap, 0)}를 넘었습니다. 추가매수는 중단하고 비중 축소를 우선 검토하세요.`);
  }

  const deviations = targets
    .filter(row => row.code)
    .map(row => ({
      ...row,
      abs: Math.abs(row.deviation),
      dayChangePct: state.prices[row.code]?.changePct || 0
    }))
    .sort((a, b) => b.abs - a.abs);

  for (const row of deviations.slice(0, 4)) {
    if (row.deviation <= -3) {
      const tone = row.dayChangePct <= -1.5 ? "하락 구간이라 분할매수 후보입니다." : "목표 대비 부족하므로 천천히 채울 후보입니다.";
      actions.push(`${row.name}: 현재 ${formatPct(row.currentWeight)}, 목표 ${formatPct(row.targetWeight)}. ${tone}`);
    } else if (row.deviation >= 3) {
      actions.push(`${row.name}: 목표보다 ${formatPct(row.deviation)} 높습니다. 급등 후라면 일부 차익실현 또는 신규매수 보류가 맞습니다.`);
    }
  }

  if (!actions.length) {
    actions.push("목표 비중과 한도 모두 큰 이탈이 없습니다. 오늘은 유지 판단이 기본입니다.");
  }

  const riskNotes = [];
  if (warnings.length) {
    riskNotes.push(`${warnings.map(row => row.name).join(", ")} 비중이 상한에 가까워졌습니다.`);
  }
  if ((summary.cashByCost / state.totalCapital) * 100 < 5) {
    riskNotes.push("현금 여력이 5% 미만입니다. 계획서의 이벤트 대응 원칙을 고려하면 추가 매수 속도를 낮추는 편이 좋습니다.");
  }
  if (state.macroNotes.trim()) {
    riskNotes.push(`오늘 메모: ${state.macroNotes.trim()}`);
  }
  if (!riskNotes.length) {
    riskNotes.push("FOMC, CPI, 고용, 환율, 유가, 금·은 가격의 변화가 AI·반도체 비중에 주는 영향을 계속 확인하세요.");
  }

  return {
    mode: "local",
    date: todayKey(),
    createdAt: new Date().toISOString(),
    title: breaches.length ? "한도 조정 우선" : "계획 유지, 괴리만 점검",
    summary: `현재 평가손익은 ${formatWon(summary.pnl)} (${formatPct(summary.totalReturn)})이고 위험자산 비중은 ${formatPct(((summary.asset["위험"] || 0) / state.totalCapital) * 100)}입니다.`,
    actions,
    risks: riskNotes,
    limits: limits.filter(row => row.weight > 0 || row.level !== "ok").slice(0, 8)
  };
}

function renderReviewObject(review) {
  if (!review) {
    return '<div class="empty">오늘 생성된 검토가 없습니다.</div>';
  }

  if (review.text) {
    return `
      <div class="review-card">
        <h3>${review.mode === "ai" ? "AI 검토" : "로컬 검토"}</h3>
        <div class="review-text"><p>${markdownish(review.text)}</p></div>
        ${review.stopReason && !["end_turn", "STOP", "completed"].includes(review.stopReason) ? `<p class="muted">응답 종료 상태: ${escapeHtml(review.stopReason)}</p>` : ""}
      </div>
    `;
  }

  return `
    <div class="review-card">
      <h3>${escapeHtml(review.title)}</h3>
      <p>${escapeHtml(review.summary)}</p>
      <h3>추천 행동</h3>
      <ul>${review.actions.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      <h3>주의 리스크</h3>
      <ul>${review.risks.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
    </div>
  `;
}

function renderReviewGuide() {
  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>AI 검토가 알려주는 것</h2>
          <p>전체 ETF 목록과 시장 상황을 함께 봅니다</p>
        </div>
      </div>
      <div class="panel-body">
        <div class="review-card">
          <h3>검토 범위</h3>
          <ul>
            <li>GAPS ETF 리스트는 후보 탐색용으로 훑고, 결과에는 행동 가능한 소수 후보만 고릅니다.</li>
            <li>KOSPI, 미국 지수, 반도체 지수, 환율, 유가, 금·은 흐름을 함께 반영합니다.</li>
            <li>채권/금리형 ETF는 신규 추천하지 않고, 이미 넣은 종목이 있을 때만 상태를 점검합니다.</li>
            <li>투자계획서의 AI·반도체 중심 전략과 현금 대응 원칙을 기준으로 판단합니다.</li>
            <li>대회 자산군/세부자산 상한을 넘기지 않는 비중 조정안을 제시합니다.</li>
          </ul>
          <h3>결과 형태</h3>
          <p>시장 판단, 현재 포트폴리오 문제, 확대 후보 최대 3개, 축소/보류 후보 최대 3개, +몇 %p 또는 -몇 %p 비중 조정, 실제 주문 전 확인할 리스크를 알려줍니다.</p>
        </div>
      </div>
    </section>
  `;
}

function renderReview() {
  const latest = state.reviews[0];
  return `
    <div class="grid two">
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2>오늘의 투자 검토</h2>
            <p>${latest ? `${latest.date} · ${latest.mode === "ai" ? "AI" : "로컬"} 분석` : "아직 없음"}</p>
          </div>
          <button class="btn primary" id="run-review"><i data-lucide="sparkles"></i>검토 생성</button>
        </div>
        <div class="panel-body review-box">
          ${renderReviewObject(latest)}
        </div>
      </section>
      ${renderReviewGuide()}

      <section class="panel">
        <div class="panel-header">
          <div>
            <h2>검토 설정</h2>
            <p>API 키가 없으면 로컬 검토로 실행</p>
          </div>
        </div>
        <div class="panel-body settings-grid">
          <div class="setting-line">
            <label for="ai-provider">AI 제공자</label>
            <select id="ai-provider">
              <option value="anthropic" ${state.aiProvider === "anthropic" ? "selected" : ""}>Claude</option>
              <option value="gemini" ${state.aiProvider === "gemini" ? "selected" : ""}>Google Gemini</option>
              <option value="openai" ${state.aiProvider === "openai" ? "selected" : ""}>OpenAI</option>
            </select>
          </div>
          <div class="setting-line">
            <label for="api-key">${providerName(state.aiProvider)} API Key</label>
            <input id="api-key" type="password" value="${escapeHtml(state.apiKey)}" placeholder="${keyPlaceholder(state.aiProvider)}" autocomplete="off" />
          </div>
          <div class="setting-line">
            <label for="ai-model">모델</label>
            <input id="ai-model" value="${escapeHtml(state.aiModel)}" />
          </div>
          <label class="switch-line">
            <input id="auto-daily" type="checkbox" ${state.autoDailyReview ? "checked" : ""} />
            하루 한 번 자동 검토
          </label>
          <div class="setting-line">
            <label for="macro-notes">오늘 메모</label>
            <textarea id="macro-notes" placeholder="예: CPI 발표 전, 원달러 급등, 유가 상승 등">${escapeHtml(state.macroNotes)}</textarea>
          </div>
          <button class="btn" id="save-settings"><i data-lucide="save"></i>저장</button>
        </div>
      </section>
    </div>
  `;
}

function renderShell() {
  const summary = portfolioSummary();
  const riskWeight = ((summary.asset["위험"] || 0) / state.totalCapital) * 100;
  const capChip = riskWeight > 70 ? "danger" : riskWeight > 63 ? "warn" : "";
  const tabs = [
    ["dashboard", "layout-dashboard", "대시보드"],
    ["trades", "receipt-text", "매매기록"],
    ["etfs", "search", "ETF목록"],
    ["review", "sparkles", "AI검토"]
  ];

  const tabContent = {
    dashboard: renderDashboard,
    trades: renderTrades,
    etfs: renderEtfList,
    review: renderReview
  }[state.activeTab]();

  app.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          <h1>DB GAPS 투자 검토</h1>
          <p>형나키즈 · 주문 실행 없음 · 마지막 시세 ${state.lastPriceFetch || "조회 전"}</p>
        </div>
        <div class="top-actions">
          <label class="input-wrap">
            <span>총 운용자금</span>
            <input id="capital-input" class="capital-input" type="number" min="0" step="10000" value="${state.totalCapital}" />
          </label>
          <span class="chip ${capChip}">위험 ${formatPct(riskWeight)} / 70%</span>
          <button class="btn" id="refresh-prices"><i data-lucide="refresh-cw"></i>시세 갱신</button>
          <button class="btn primary" id="quick-review"><i data-lucide="sparkles"></i>오늘 검토</button>
        </div>
      </header>

      <nav class="nav">
        ${tabs
          .map(([id, icon, label]) => `
            <button class="nav-tab ${state.activeTab === id ? "active" : ""}" data-tab="${id}">
              <i data-lucide="${icon}"></i>${label}
            </button>
          `)
          .join("")}
      </nav>

      <main>${tabContent}</main>
      <div class="toast ${state.toast ? "show" : ""}">${escapeHtml(state.toast)}</div>
    </div>
  `;

  bindEvents();
  if (window.lucide) window.lucide.createIcons();
}

function showToast(message) {
  state.toast = message;
  renderShell();
  setTimeout(() => {
    state.toast = "";
    renderShell();
  }, 2200);
}

function bindEvents() {
  document.querySelectorAll("[data-tab]").forEach(button => {
    button.addEventListener("click", () => {
      state.activeTab = button.dataset.tab;
      renderShell();
    });
  });

  $("#capital-input")?.addEventListener("change", event => {
    state.totalCapital = Number(event.target.value || 0);
    saveState();
    renderShell();
  });

  $("#refresh-prices")?.addEventListener("click", () => refreshAll(true));
  $("#quick-review")?.addEventListener("click", runReview);
  $("#run-review")?.addEventListener("click", runReview);

  $("#trade-code")?.addEventListener("change", event => {
    state.selectedCode = event.target.value;
    renderShell();
  });

  $("#trade-form")?.addEventListener("submit", event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const trade = {
      id: crypto.randomUUID(),
      code: form.get("code"),
      date: form.get("date") || todayKey(),
      price: Number(form.get("price") || 0),
      qty: Number(form.get("qty") || 0),
      note: String(form.get("note") || "")
    };
    if (!trade.code || trade.price <= 0 || trade.qty <= 0) {
      showToast("매수가와 수량을 확인해 주세요.");
      return;
    }
    state.trades.push(trade);
    state.selectedCode = trade.code;
    saveState();
    showToast("매수 기록을 추가했습니다.");
  });

  document.querySelectorAll("[data-delete-trade]").forEach(button => {
    button.addEventListener("click", () => {
      state.trades = state.trades.filter(trade => trade.id !== button.dataset.deleteTrade);
      saveState();
      showToast("매수 기록을 삭제했습니다.");
    });
  });

  $("#etf-search")?.addEventListener("input", event => {
    state.search = event.target.value;
    renderShell();
  });

  $("#clear-search")?.addEventListener("click", () => {
    state.search = "";
    renderShell();
  });

  $("#save-settings")?.addEventListener("click", () => {
    state.aiProvider = $("#ai-provider")?.value || state.aiProvider;
    state.apiKey = $("#api-key")?.value.trim() || "";
    state.aiModel = $("#ai-model")?.value.trim() || state.aiModel;
    state.macroNotes = $("#macro-notes")?.value || "";
    state.autoDailyReview = $("#auto-daily")?.checked ?? true;
    saveState();
    showToast("검토 설정을 저장했습니다.");
  });

  $("#ai-provider")?.addEventListener("change", event => {
    state.aiProvider = event.target.value;
    state.aiModel = defaultModel(state.aiProvider);
    renderShell();
  });
}

async function refreshPrices(notify = false) {
  const codes = [
    ...new Set([
      ...state.plan.enrichedRows.filter(row => row.code).map(row => row.code),
      ...state.trades.map(trade => trade.code)
    ])
  ];
  if (!codes.length) return;

  try {
    const response = await fetch(`/api/prices?codes=${codes.join(",")}`);
    const data = await response.json();
    state.prices = { ...state.prices, ...(data.prices || {}) };
    state.priceErrors = data.errors || [];
    state.lastPriceFetch = new Date().toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    renderShell();
    if (notify) showToast("시세를 갱신했습니다.");
  } catch (error) {
    showToast(error?.message || "시세 갱신에 실패했습니다.");
  }
}

async function refreshMarket(notify = false) {
  try {
    const response = await fetch("/api/market");
    const data = await response.json();
    state.market = data.indicators || [];
    state.marketErrors = data.errors || [];
    state.lastMarketFetch = new Date().toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    renderShell();
    if (notify) showToast("시장 지표를 갱신했습니다.");
  } catch (error) {
    state.marketErrors = [{ message: error?.message || "시장 지표 갱신 실패" }];
    renderShell();
  }
}

async function refreshAll(notify = false) {
  await Promise.all([refreshPrices(false), refreshMarket(false)]);
  if (notify) showToast("시세와 시장 지표를 갱신했습니다.");
}

function reviewPayload() {
  const summary = portfolioSummary();
  const activeCodes = new Set([
    ...summary.positions.map(position => position.code),
    ...state.plan.enrichedRows.filter(row => row.code).map(row => row.code)
  ]);
  const etfUniverse = state.etfs
    .filter(etf => !isBondEtf(etf))
    .map(etf => ({
      code: etf.code,
      name: etf.name,
      assetType: etf.assetType,
      category: normalizeCategory(etf.category),
      index: etf.index,
      aum: etf.aum
    }));
  const bondWatchlist = state.etfs
    .filter(etf => isBondEtf(etf) && activeCodes.has(etf.code))
    .map(etf => ({
      code: etf.code,
      name: etf.name,
      assetType: etf.assetType,
      category: normalizeCategory(etf.category),
      index: etf.index,
      aum: etf.aum
    }));
  return {
    date: todayKey(),
    capital: state.totalCapital,
    portfolio: {
      invested: summary.invested,
      currentValue: summary.currentValue,
      cashByCost: summary.cashByCost,
      pnl: summary.pnl,
      totalReturn: summary.totalReturn,
      positions: summary.positions
    },
    limits: limitRows(summary),
    prices: state.prices,
    market: {
      indicators: state.market,
      fetchedAt: state.lastMarketFetch
    },
    etfUniverse,
    bondWatchlist,
    universePolicy:
      "비채권 ETF는 후보 탐색용으로 검토하되 결과에는 소수만 추천한다. 채권/금리형 ETF는 신규 추천하지 말고 bondWatchlist 또는 현재 보유 종목만 상태 점검한다.",
    macroNotes: state.macroNotes,
    strategy: {
      summary: state.plan.strategySummary,
      plannedEtfs: state.plan.enrichedRows
        .filter(row => row.code)
        .map(row => ({
          code: row.code,
          name: row.name,
          category: row.category,
          targetWeight: row.targetWeight
        }))
    }
  };
}

async function runReview() {
  if (state.busy) return;
  state.busy = true;
  state.aiProvider = $("#ai-provider")?.value || state.aiProvider;
  state.apiKey = $("#api-key")?.value.trim() || state.apiKey;
  state.aiModel = $("#ai-model")?.value.trim() || state.aiModel;
  state.macroNotes = $("#macro-notes")?.value || state.macroNotes;

  try {
    await refreshAll(false);
    let review;
    if (state.apiKey) {
      const response = await fetch("/api/ai-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...reviewPayload(),
          provider: state.aiProvider,
          apiKey: state.apiKey,
          model: state.aiModel
        })
      });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || "AI 검토 실패");
      review =
        data.mode === "ai"
          ? {
              mode: "ai",
              date: todayKey(),
              createdAt: data.createdAt,
              provider: data.provider || state.aiProvider,
              model: data.model,
              stopReason: data.stopReason,
              text: data.text
            }
          : generateLocalReview();
    } else {
      review = generateLocalReview();
    }

    state.reviews = [review, ...state.reviews.filter(item => item.date !== review.date)].slice(0, 30);
    state.activeTab = "review";
    saveState();
    renderShell();
    showToast("오늘 검토를 생성했습니다.");
  } catch (error) {
    showToast(error?.message || "검토 생성에 실패했습니다.");
  } finally {
    state.busy = false;
  }
}

async function init() {
  loadState();
  const [etfs, plan] = await Promise.all([
    fetch("./data/etfs.json").then(response => response.json()),
    fetch("./data/plan.json").then(response => response.json())
  ]);
  state.etfs = etfs;
  state.plan = plan;
  enrichPlan();
  renderShell();
  await refreshAll(false);

  const hasTodayReview = state.reviews.some(review => review.date === todayKey());
  if (state.autoDailyReview && !hasTodayReview) {
    const review = generateLocalReview();
    state.reviews = [review, ...state.reviews].slice(0, 30);
    saveState();
    renderShell();
  }
}

init().catch(error => {
  app.innerHTML = `<div class="app-shell"><div class="panel"><div class="panel-body">앱을 불러오지 못했습니다: ${escapeHtml(error.message)}</div></div></div>`;
});
