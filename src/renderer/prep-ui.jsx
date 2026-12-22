import { useEffect, useState } from "react";
import { Badge, Grid, Heading, message, run } from "./common.jsx";

const won = (price) => price === null ? "미입력" : `${price.toLocaleString("ko-KR")}원`;
const checkTone = { "확인됨": "green", "확인 필요": "red", "참고": "gray" };

// N04: 갱신 준비 자료. 회차를 고르면 영업 확인사항, 라이선스 구성, 지난 회차 이력을 보여준다.
// 2026-12-22 사용자 결정: 고객 안내문 초안은 메일 기능과 함께 후순위로 미뤘다.
export function Preparation({ contract: c, go }) {
  const [termId, setTermId] = useState(c.termId);
  const [prep, setPrep] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    run("preparation", c.id, Number(termId)).then((value) => { if (!stale) { setPrep(value); setError(""); } })
      .catch((e) => { if (!stale) setError(message(e)); });
    return () => { stale = true; };
  }, [c.id, termId]);
  const needed = prep ? prep.checks.filter((check) => check.state === "확인 필요").length : 0;
  return <>
    <Heading title="갱신 준비 자료" detail={`${c.customer} · ${c.vendor} / ${c.product}`}>
      <div className="actions">
        <select aria-label="회차 선택" value={termId} onChange={(e) => setTermId(Number(e.target.value))}>
          {c.terms.map((t) => <option key={t.id} value={t.id}>{t.term_no}회차 · {t.end_at} 종료</option>)}
        </select>
        <button onClick={() => go("detail", { id: c.id })}>계약 상세로</button>
      </div>
    </Heading>
    {error && <p className="error">{error}</p>}
    {prep && <>
      <div className="metrics detail-metrics">
        <article><span>회차</span><strong>{prep.term.termNo}회차</strong><small>{prep.term.start ?? "시작일 미입력"} ~ {prep.term.end}</small></article>
        <article><span>응답</span><Badge round>{prep.term.response}</Badge><small>{prep.term.reason ?? " "}</small></article>
        <article><span>라이선스</span><strong>{prep.term.quantity}개</strong><small>이전 구매가 {won(prep.term.price)}</small></article>
        <article><span>확인 필요</span><strong>{needed}건</strong><small>담당 {prep.term.salesName ?? "미지정"}</small></article>
      </div>
      <section className="panel spaced"><h2>영업 확인사항</h2>
        <p className="muted">저장된 정보로 자동 점검한 결과입니다. 비어 있는 정보는 계약 수정이나 갱신 진행 기록에서 채워 주세요.</p>
        <Grid headers={["항목", "결과", "내용"]} rows={prep.checks.map((check) => ({
          id: check.label, cells: [check.label, <span className={`badge ${checkTone[check.state]}`}>{check.state}</span>, check.detail],
        }))} />
      </section>
      <section className="panel spaced"><h2>라이선스 구성</h2>
        <Grid headers={["구분", "추가일", "수량", "종료일"]} rows={prep.licenses.map((l) => ({
          id: l.id, cells: [l.is_additional ? "추가" : "최초", l.added_at ?? "—", l.quantity, prep.term.end],
        }))} empty="등록된 라이선스가 없습니다." />
      </section>
      <section className="panel spaced"><h2>지난 회차 이력</h2>
        <Grid headers={["회차", "기간", "수량", "이전 구매가", "담당 영업자", "응답", "미갱신 사유", "메모"]} rows={prep.past.map((t) => ({
          id: t.termId, cells: [`${t.termNo}회차`, `${t.start ?? "—"} ~ ${t.end}`, t.quantity, won(t.price), t.salesName ?? "미지정",
            <Badge round>{t.response}</Badge>, t.reason ?? "—", t.memo || "—"],
        }))} empty="이 회차보다 앞선 회차가 없습니다." />
      </section>
    </>}
  </>;
}
