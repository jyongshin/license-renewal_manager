import { useEffect, useState } from "react";
import { Badge, Field, Grid, Heading, message, run } from "./common.jsx";

const percent = (rate) => rate === null ? "—" : `${(rate * 100).toFixed(1)}%`;

// N05: 월간 보고. 선택한 달에 종료되는 회차를 기준으로 집계하고, 미확인 건수를 항상 함께 보여준다.
export function MonthlyReport({ data, open }) {
  const [month, setMonth] = useState(data.today.slice(0, 7));
  const [report, setReport] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let stale = false;
    if (!month) return;
    run("monthlyReport", month).then((result) => { if (!stale) setReport(result); })
      .catch((error) => { if (!stale) setFeedback(message(error)); });
    return () => { stale = true; };
  }, [month, data]);
  async function exportAll() {
    setBusy(true);
    try {
      const path = await run("exportAll");
      if (path) setFeedback(`전체 데이터를 저장했습니다 · ${path}`);
    } catch (error) { setFeedback(message(error)); } finally { setBusy(false); }
  }
  return <>
    <Heading title="월간 보고" detail="선택한 달에 종료되는 회차의 응답을 집계합니다.">
      <button className="primary" disabled={busy} onClick={() => void exportAll()}>전체 데이터 엑셀로 내보내기</button>
    </Heading>
    {feedback && <p className="info">{feedback}</p>}
    <div className="filters"><Field label="조회할 달"><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field></div>
    {report && <>
      <div className="metrics">
        <article className="metric blue"><span>{report.month} 종료 회차</span><strong>{report.total}<small>건</small></strong></article>
        <article className="metric green"><span>갱신</span><strong>{report.renewed}<small>건</small></strong></article>
        <article className="metric yellow"><span>미갱신</span><strong>{report.notRenewed}<small>건</small></strong></article>
        <article className="metric red"><span>미확인</span><strong>{report.unknown}<small>건</small></strong></article>
      </div>
      <p className="info">
        갱신율 <strong>{percent(report.rate)}</strong> (갱신 {report.renewed}건 ÷ 종료 회차 {report.total}건)
        {" · "}미확인 {report.unknown}건{report.total === 0 && " · 이 달에 종료되는 회차가 없습니다."}
      </p>
      <div className="split">
        <section className="panel"><h2>미갱신 사유</h2>
          <Grid headers={["사유", "건수"]} rows={report.reasons.map((r) => ({ id: r.code, cells: [r.code, `${r.count}건`] }))} />
          {report.otherReasons.length > 0 && <><h2>기타 사유 설명</h2>
            <ul className="compact-list">{report.otherReasons.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
        </section>
        <section className="panel"><h2>집계 기준</h2>
          <ul className="compact-list">
            <li>종료일이 선택한 달에 있는 회차를 셉니다. 종료되었거나 갱신 완료된 회차도 포함합니다.</li>
            <li>응답은 회차별 가장 최근 기록을 씁니다. 기록이 없으면 미확인입니다.</li>
            <li>갱신율 = 갱신 건수 ÷ 해당 월 종료 회차 수</li>
          </ul>
        </section>
      </div>
      <section className="panel spaced"><h2>대상 회차 {report.rows.length}건</h2>
        <Grid headers={["고객 · 제품", "회차", "종료일", "담당 영업자", "응답", "미갱신 사유", "메모"]} rows={report.rows.map((r) => ({
          id: r.termId, cells: [<button className="link" onClick={() => open(r.contractId)}>{r.customer} · {r.vendor} / {r.product}</button>,
            `${r.termNo}회차`, r.end, r.salesName ?? "미지정", <Badge round>{r.response}</Badge>,
            r.response === "미갱신" ? (r.reasonCode ?? "사유 미입력") + (r.reasonCode === "기타" && r.reasonText ? ` · ${r.reasonText}` : "") : "—",
            r.memo ?? "—"],
        }))} empty="이 달에 종료되는 회차가 없습니다." />
      </section>
    </>}
  </>;
}
