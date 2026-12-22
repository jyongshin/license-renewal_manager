import { useEffect, useState } from "react";
import { Badge, Field, Form, Grid, Heading, api, message, run, stamp } from "./common.jsx";

export function Holidays({ data, change }) {
  const [year, setYear] = useState(data.today.slice(0, 4));
  const [selected, setSelected] = useState(null);
  const items = data.holidays.filter((h) => !year || h.holiday_date.startsWith(year));
  return <>
    <Heading title="휴일 관리" detail="등록된 휴일의 발송은 직전 영업일 오전 10시로 조정됩니다." />
    <div className="split">
      <Form key={selected?.id ?? "new"} className="panel" text="휴일 저장" onSave={async (v) => {
        await change("changeHoliday", v.date, v.name, v.type);
        setYear(v.date.slice(0, 4));
        setSelected(null);
      }}>
        <h2>{selected ? "선택한 휴일 수정" : "휴일 추가"}</h2>
        <Field label="날짜" name="date" type="date" required defaultValue={selected?.holiday_date ?? ""} />
        <Field label="휴일명" name="name" required defaultValue={selected?.name ?? ""} />
        <Field label="구분"><select name="type" defaultValue={selected?.holiday_type}><option>공휴일</option><option>임시공휴일</option><option>회사 휴일</option></select></Field>
      </Form>
      <section className="panel"><h2>등록된 휴일</h2>
        <Field label="조회 연도"><input value={year} onChange={(e) => setYear(e.target.value)} maxLength={4} inputMode="numeric" /></Field>
        {!items.length && <p className="info">선택한 연도의 휴일이 아직 등록되지 않았습니다.</p>}
        <Grid headers={["날짜", "휴일명", "구분", "관리"]} rows={items.map((h) => ({
          id: h.id, cells: [h.holiday_date, h.name, h.holiday_type, <div className="actions">
            <button onClick={() => setSelected(h)}>수정</button>
            <button onClick={() => { if (window.confirm(`${h.name}을 목록에서 삭제할까요?`)) void change("changeHoliday", h.holiday_date, null); }}>삭제</button>
          </div>],
        }))} />
      </section>
    </div>
  </>;
}

export function Alerts({ data, open, change }) {
  const [all, setAll] = useState(false);
  const rows = data.alerts.filter((a) => all || !a.resolved_at);
  return <>
    <Heading title="알림함" detail={`처리 대기 ${data.alerts.filter((a) => !a.resolved_at).length}건`}>
      <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> 처리 완료 포함</label>
    </Heading>
    <Grid headers={["알림", "계약", "생성 시각", "처리 상태", "조치"]} rows={rows.map((a) => ({
      id: a.id, cells: [a.alert_type === "D-15 전날" ? "D-15 발송 전 확인" : a.alert_type, a.contract_id ?
        <button className="link" onClick={() => open(a.contract_id)}>{a.customer} · {a.product}</button> : "—",
      stamp(a.created_at), a.resolved_at ? "처리 완료" : "미처리", !a.resolved_at &&
        <button onClick={() => void change("resolveAlert", a.id)}>처리 완료</button>],
    }))} empty="확인할 관리자 알림이 없습니다." />
  </>;
}

const sendStatuses = ["예정", "발송 중", "성공", "실패", "취소", "건너뜀", "초안 생성", "발송 확인", "초안 삭제됨"];

export function MailHistory({ data, open, refresh }) {
  const [activity, setActivity] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [filter, setFilter] = useState("");
  const [resend, setResend] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const load = () => {
      void api.getMailActivity().then(setActivity).catch(() => {});
      void api.getDrafts().then(setDrafts).catch(() => {});
    };
    load();
    const timer = setInterval(load, 4_000);
    return () => clearInterval(timer);
  }, []);
  async function review(id, sent) {
    if (!window.confirm("메일 서버 또는 Outlook에서 확인한 결과를 기록할까요?")) return;
    try {
      await api.reviewMail(id, sent);
      await refresh();
      setFeedback("확인 결과를 기록했습니다.");
    } catch (error) { setFeedback(message(error)); }
  }
  // N07: 발송 이력에서 해당 초안을 Outlook 창으로 바로 연다.
  async function openDraft(id) {
    setBusy(true);
    try {
      await api.openDraft(id);
      setFeedback("Outlook에서 초안을 열었습니다. 내용을 확인한 뒤 Outlook에서 보내기를 눌러 주세요.");
    } catch (error) {
      setFeedback(message(error));
      await refresh();
    } finally { setBusy(false); }
  }
  async function checkNow() {
    setBusy(true);
    try {
      const changed = await api.checkDrafts();
      await refresh();
      setDrafts(await api.getDrafts());
      setFeedback(changed ? `Outlook을 확인해 ${changed}건의 상태를 바꿨습니다.` : "Outlook을 확인했습니다. 바뀐 상태가 없습니다. (Outlook이 열려 있을 때만 확인합니다)");
    } catch (error) { setFeedback(message(error)); } finally { setBusy(false); }
  }
  const recent = new Map(activity.slice().reverse().map((row) => [row.id, row]));
  const draftOf = new Map(drafts.filter((d) => d.notice_id).map((d) => [d.notice_id, d]));
  return <>
    <Heading title="발송 이력" detail="메일 발송 결과와 고객 응답을 함께 확인합니다.">
      {drafts.length > 0 && <button disabled={busy} onClick={() => void checkNow()}>Outlook 보낸 편지함 지금 확인</button>}
    </Heading>
    <div className="filters"><select aria-label="발송 상태" value={filter} onChange={(e) => setFilter(e.target.value)}>
      <option value="">전체 결과</option>{sendStatuses.map((s) => <option key={s}>{s}</option>)}
    </select></div>
    {feedback && <p className="info">{feedback}</p>}
    {resend && <Form key={resend.id} className="panel" text="재발송" onSave={async (v) => {
      const result = await api.resendMail(resend.id, v.recipient);
      setFeedback(result.status === "accepted" ? result.draft ? "Outlook 임시 보관함에 초안을 다시 만들었습니다."
        : result.path ? `메일 파일 저장 · ${result.path}` : "서버가 재발송을 접수했습니다." : result.reason);
      setResend(null);
      await refresh();
    }}><Field label="수정한 받는 사람" name="recipient" type="email" required defaultValue={resend.sent_to} />
      <button type="button" onClick={() => setResend(null)}>취소</button></Form>}
    <Grid headers={["계약", "회차 / 유형", "발송 시각", "수신 / 참조", "발송 결과", "응답", "조치"]} rows={data.history.filter(
      (n) => !filter || n.send_status === filter,
    ).map((n) => {
      const draft = draftOf.get(n.id);
      return {
        id: n.id, cells: [<button className="link" onClick={() => open(n.contract_id)}>{n.customer} · {n.product}</button>,
          `${n.term_no}회차 · ${n.notice_type}`, n.sent_at ? stamp(n.sent_at) : `${n.scheduled_date} 10:00`,
          n.sent_to ? <>{n.sent_to}{n.sent_cc && <small>참조 {n.sent_cc}</small>}</> : "—",
          <><Badge>{n.send_status}</Badge>{n.fail_reason && <small>{n.fail_reason}</small>}
            {n.send_status === "초안 생성" && draft && <small>{stamp(draft.created_at)} 초안 · 아직 보내지 않음</small>}
            {n.send_status === "초안 삭제됨" && <small>보내지 않은 채 Outlook에서 지워졌습니다</small>}
            {n.retry_at && <small>재시도 {stamp(n.retry_at)}</small>}</>,
          <Badge round>{n.response}</Badge>, draft && n.send_status === "초안 생성" ?
            <button disabled={busy} onClick={() => void openDraft(draft.id)}>Outlook에서 초안 열기</button> : recent.get(n.id)?.can_resend ?
            <button onClick={() => setResend(n)}>수신 수정</button> : recent.get(n.id)?.needs_review ?
              <div className="actions"><button onClick={() => void review(n.id, true)}>발송 확인</button>
                <button onClick={() => void review(n.id, false)}>미발송 확인</button></div> : "—"],
      };
    })} />
    {drafts.length > 0 && <section className="panel spaced"><h2>Outlook 초안 {drafts.length}건</h2>
      <p className="muted">프로그램이 관리자 Outlook 임시 보관함에 만든 초안입니다. 영업담당자 내부 메일(D-15 사전 공유, D-10 알림)도 포함합니다.
        Outlook이 열려 있으면 5분마다 보낸 편지함을 확인합니다.</p>
      <Grid headers={["만든 시각", "유형", "계약", "받는 사람", "제목", "상태", "조치"]} rows={drafts.map((d) => ({
        id: d.id, cells: [stamp(d.created_at), d.kind, d.contract_id ?
          <button className="link" onClick={() => open(d.contract_id)}>{d.customer} · {d.product}</button> : "여러 계약 묶음",
          <>{d.recipient}{d.cc && <small>참조 {d.cc}</small>}</>, d.subject,
          <><Badge>{d.state}</Badge>{d.sent_at && <small>{stamp(d.sent_at)} 보냄</small>}
            {d.state === "초안 삭제됨" && <small>보내지 않은 채 지워졌습니다</small>}</>,
          d.state === "초안 생성" ? <button disabled={busy} onClick={() => void openDraft(d.id)}>Outlook에서 초안 열기</button> : "—"],
      }))} />
    </section>}
  </>;
}
// N03: the fixed-template Excel import was replaced by the column-mapping import in import-ui.jsx.
