import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useState } from "react";
import { api, message, run } from "./common.jsx";
import { ContractDetail, ContractForm, ContractList, Dashboard, TermAction } from "./contracts-ui.jsx";
import { Alerts, Holidays, MailHistory } from "./operations-ui.jsx";
import { MarketplaceImport } from "./import-ui.jsx";
import { MonthlyReport } from "./report-ui.jsx";
import { Preparation } from "./prep-ui.jsx";
import { Settings, Unlock } from "./settings-ui.jsx";
import { Today } from "./today-ui.jsx";

// N02: the first screen is 오늘 처리할 일; the dashboard stays in the menu.
const pages = [
  ["today", "오늘 처리할 일"], ["dashboard", "대시보드"], ["list", "계약 목록"], ["history", "발송 이력"], ["alerts", "알림함"],
  ["report", "월간 보고"], ["import", "엑셀 가져오기"], ["holidays", "휴일 관리"], ["settings", "설정"],
];
const contractPages = ["new", "detail", "edit", "add", "renew", "revive", "prep"];

function App() {
  const [locked, setLocked] = useState(null);
  const [data, setData] = useState(null);
  const [route, setRoute] = useState({ page: "today", version: 0 });
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState("");
  const refresh = useCallback(async () => {
    const [snapshot, contract] = await Promise.all([
      run("snapshot"), route.id ? run("detail", route.id) : Promise.resolve(null),
    ]);
    setData(snapshot);
    setDetail(contract);
    return snapshot;
  }, [route.id]);
  useEffect(() => {
    api.lock("state").then(setLocked).catch((error) => setNotice(message(error)));
  }, []);
  useEffect(() => {
    if (locked !== false) return;
    let disposed = false;
    const update = async () => {
      try {
        const [snapshot, contract] = await Promise.all([run("snapshot"), route.id ? run("detail", route.id) : null]);
        if (!disposed) { setData(snapshot); setDetail(contract); }
      } catch (error) { if (!disposed) setNotice(message(error)); }
    };
    void update();
    const timer = setInterval(update, 10_000);
    return () => { disposed = true; clearInterval(timer); };
  }, [locked, route.id]);
  const go = (page, options = {}) => {
    setNotice("");
    setRoute((before) => ({ page, ...options, version: before.version + 1 }));
    document.querySelector(".workspace")?.scrollTo(0, 0);
  };
  const open = (id) => go("detail", { id });
  const change = async (action, ...args) => {
    try {
      const result = await run(action, ...args);
      await refresh();
      setNotice("저장했습니다.");
      return result;
    } catch (error) {
      setNotice(message(error));
      throw error;
    }
  };
  if (locked === true) return <Unlock onUnlock={() => setLocked(false)} />;
  if (!data) return <main className="unlock-shell"><h1>라이선스 갱신 관리</h1><p>{notice || "데이터를 불러오는 중입니다."}</p></main>;
  const common = { data, go, open, change, refresh, route };
  const counts = data.alerts.filter((a) => !a.resolved_at).length;
  let page;
  if (route.page === "today") page = <Today {...common} />;
  else if (route.page === "dashboard") page = <Dashboard {...common} />;
  else if (route.page === "list") page = <ContractList {...common} />;
  else if (route.page === "new") page = <ContractForm {...common} save={async (value) => open(await change("register", value))} />;
  else if (route.page === "history") page = <MailHistory {...common} />;
  else if (route.page === "holidays") page = <Holidays {...common} />;
  else if (route.page === "alerts") page = <Alerts {...common} />;
  else if (route.page === "report") page = <MonthlyReport {...common} />;
  else if (route.page === "import") page = <MarketplaceImport {...common} />;
  else if (route.page === "settings") page = <Settings {...common} />;
  else if (detail?.id === route.id) {
    if (route.page === "detail") page = <ContractDetail {...common} contract={detail} />;
    else if (route.page === "prep") page = <Preparation {...common} contract={detail} />;
    else if (route.page === "edit") page = <ContractForm {...common} current={detail} save={async (value) => open(await change("edit", detail.id, value))} />;
    else page = <TermAction {...common} kind={route.page} contract={detail} />;
  } else page = <p className="info">계약 정보를 불러오는 중입니다.</p>;
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span aria-hidden="true" className="brand-mark">▣</span><span>갱신 관리</span></div>
      <nav aria-label="주 메뉴">{pages.map(([key, label]) => {
        const selected = key === route.page || (key === "list" && contractPages.includes(route.page));
        return <button type="button" key={key} className={selected ? "nav-active" : ""} aria-current={selected ? "page" : undefined}
          onClick={() => go(key)}>{label}{key === "alerts" && counts > 0 && <span className="nav-count">{counts}</span>}</button>;
      })}</nav>
    </aside>
    <main className="workspace">
      <div className="page-content">
        {data.presentation && <div className="banner blue" role="note">시연판 · 예시 데이터는 종료하면 초기화됩니다. 메일은 파일로만 출력됩니다.</div>}
        {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice("")} aria-label="메시지 닫기">×</button></div>}
        <div key={route.version}>{page}</div>
      </div>
    </main>
  </div>;
}

createRoot(document.querySelector("#app")).render(<App />);
