import { useEffect, useState } from "react";
import { Badge, Field, Form, Grid, Heading, api, dateOnly, remaining, run, stamp } from "./common.jsx";

function ContractTable({ items, today, open }) {
  return <Grid headers={["벤더 / 솔루션", "수신 대상", "최종 고객사", "담당 영업자", "종료일", "남은 기간", "계약 상태", "응답"]}
    rows={items.map((c) => ({ id: c.id, cells: [
      <button className="link" onClick={() => open(c.id)}>{c.vendor} / {c.product}</button>,
      c.recipient, c.customer, c.salesName ?? "미지정", c.end,
      remaining(today, c.end) >= 0 ? `D-${remaining(today, c.end)}` : "만료",
      <Badge>{c.status}</Badge>, <Badge round>{c.response}</Badge>,
    ] }))} empty="등록된 계약이 없습니다." />;
}

export function Dashboard({ data, open, go }) {
  const [runtime, setRuntime] = useState(null);
  useEffect(() => {
    const check = () => void api.getStatus().then(setRuntime).catch(() => {});
    check();
    const timer = setInterval(check, 5_000);
    return () => clearInterval(timer);
  }, []);
  const active = data.contracts.filter((c) => c.status === "진행 중");
  const close = active.filter((c) => remaining(data.today, c.end) <= 30);
  const pending = active.filter((c) => c.response === "미확인");
  const renewed = data.contracts.filter((c) => c.termNo > 1);
  const alerts = data.alerts.filter((a) => !a.resolved_at);
  const noHolidays = !data.holidays.some((h) => h.holiday_date.startsWith(data.today.slice(0, 4)));
  const delayed = alerts.filter((a) => a.alert_type === "지연 발송").length;
  const d15 = data.history.filter((row) => row.notice_type === "D-15 리마인드" && row.send_status === "예정" && row.response === "미확인").length;
  return <>
    <Heading title="대시보드" detail={`${data.today} · 한국 시간`}><button className="primary" onClick={() => go("new")}>＋ 계약 등록</button></Heading>
    {!!alerts.length && <button className="banner red" onClick={() => go("alerts")}>처리할 관리자 알림 {alerts.length}건{delayed ? ` · 지연 발송 ${delayed}건` : ""}</button>}
    {noHolidays && <button className="banner yellow" onClick={() => go("holidays")}>올해 등록된 휴일이 없습니다. 휴일 목록을 확인해 주세요.</button>}
    <div className="metrics">{[
      ["종료 임박", close.length, "yellow", () => go("list", { filter: "due" })],
      ["응답 미확인", pending.length, "red", () => go("list", { response: "미확인" })],
      ["진행 중인 계약", active.length, "blue", () => go("list", { status: "진행 중" })],
      ["갱신 이력이 있는 계약", renewed.length, "green", () => go("list", { filter: "renewed" })],
    ].map(([label, count, color, action]) => <button key={label} className={`metric ${color}`} onClick={action}>
      <span>{label}</span><strong>{count}<small>건</small></strong>
    </button>)}</div>
    <section className="panel"><div className="section-heading"><h2>조치가 필요한 계약</h2><button className="link" onClick={() => go("list")}>계약 전체 보기</button></div>
      <ContractTable items={close} today={data.today} open={open} />
    </section>
    <div className="dashboard-foot"><span>D-15 발송 예정 중 미확인 {d15}건</span>
      <span>최근 발송 확인 {stamp(runtime?.lastCheck)} KST{runtime?.checkFailed ? " · 확인 오류" : ""}</span></div>
  </>;
}

export function ContractList({ data, route, open, go }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState(route.status ?? "");
  const [response, setResponse] = useState(route.response ?? "");
  const [shape, setShape] = useState("");
  const rows = data.contracts.filter((c) => (!status || c.status === status) && (!response || c.response === response) &&
    (!shape || c.route === shape) && (!route.filter || (route.filter === "due" ? c.status === "진행 중" && remaining(data.today, c.end) <= 30 : c.termNo > 1)) &&
    [c.vendor, c.product, c.customer, c.account, c.recipient, c.salesName].some((s) => (s ?? "").toLowerCase().includes(query.trim().toLowerCase())));
  return <>
    <Heading title="계약 목록" detail={`검색 결과 ${rows.length}건`}><button className="primary" onClick={() => go("new")}>＋ 계약 등록</button></Heading>
    <div className="filters">
      <input aria-label="계약 검색" placeholder="벤더, 제품, 고객사, 대표 계정 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
      <select aria-label="계약 상태" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">전체 상태</option><option>진행 중</option><option>종료</option></select>
      <select aria-label="응답 상태" value={response} onChange={(e) => setResponse(e.target.value)}><option value="">전체 응답</option><option>미확인</option><option>갱신</option><option>미갱신</option></select>
      <select aria-label="계약 구분" value={shape} onChange={(e) => setShape(e.target.value)}><option value="">전체 구분</option><option>직접 계약</option><option>파트너사 경유</option></select>
      {route.filter && <button onClick={() => go("list")}>보기 조건 해제</button>}
    </div>
    <ContractTable items={rows} today={data.today} open={open} />
  </>;
}

export function ContractForm({ data, current, save, go }) {
  const [start, setStart] = useState(current ? current.start ?? "" : data.today);
  const [years, setYears] = useState(current?.years ?? 1);
  const [end, setEnd] = useState(current?.end ?? "");
  const [preview, setPreview] = useState(null);
  const [vendor, setVendor] = useState(current?.vendor ?? "");
  const [salesName, setSalesName] = useState(current?.salesName ?? "");
  const [cc, setCc] = useState(current?.cc ?? "");
  useEffect(() => {
    let cancelled = false;
    if ((start || end) && Number(years) > 0) run("preview", start, Number(years), end)
      .then((value) => { if (!cancelled) setPreview(value); })
      .catch(() => { if (!cancelled) setPreview(null); });
    else setPreview(null);
    return () => { cancelled = true; };
  }, [start, years, end]);
  function chooseVendor(value) {
    setVendor(value);
    const same = data.catalog.find((item) => item.vendor === value && item.salesName);
    if (same) {
      setSalesName(same.salesName);
      setCc(same.email);
    }
  }
  return <>
    <Heading title={current ? "계약 수정" : "계약 등록"} detail="계약 정보와 발송 대상, 라이선스 기간을 입력합니다.">
      <button onClick={() => current ? go("detail", { id: current.id }) : go("list")}>돌아가기</button>
    </Heading>
    <Form className="panel form-panel" text={current ? "수정 내용 저장" : "계약 저장"} onSave={(v) => save({
      ...v, years: Number(v.years), quantity: Number(v.quantity),
    })}>
      <h2>계약 정보</h2>
      <div className="field-grid">
        <Field label="벤더"><input name="vendor" list="contract-vendors" value={vendor} onChange={(e) => chooseVendor(e.target.value)} required /></Field>
        <datalist id="contract-vendors">{[...new Set(data.catalog.map((row) => row.vendor))].map((value) => <option key={value} value={value} />)}</datalist>
        <Field label="솔루션"><input name="product" list="contract-products" defaultValue={current?.product} required /></Field>
        <datalist id="contract-products">{data.catalog.filter((row) => row.vendor === vendor).map((row) => <option key={row.product} value={row.product} />)}</datalist>
        <Field label="최종 고객사" name="customer" defaultValue={current?.customer} required />
        <Field label="파트너사 (직접 계약은 비워 두기)" name="partner" defaultValue={current?.route === "파트너사 경유" ? current.recipient : ""} />
        <Field label="대표 라이선스 계정 (모르면 비워 두기)" name="account" defaultValue={current?.account ?? ""} />
        <Field label="최초 라이선스 수량" name="quantity" type="number" min="1" defaultValue={current?.licenses?.find((l) => !l.is_additional)?.quantity ?? 1} required />
      </div>
      <h2>발송 대상</h2>
      <div className="field-grid">
        <Field label="수신 담당자 이름" name="contactName" defaultValue={current?.contactName} />
        <Field label="수신 이메일 (To)" name="to" type="email" defaultValue={current?.to} />
        <Field label="영업담당자 이름 (모르면 비워 두기)"><input name="salesName" value={salesName ?? ""} onChange={(e) => setSalesName(e.target.value)} /></Field>
        <Field label="영업담당자 이메일 (CC)"><input type="email" name="cc" value={cc} onChange={(e) => setCc(e.target.value)} /></Field>
      </div>
      <h2>라이선스 기간</h2>
      <div className="field-grid">
        <Field label="시작일 (모르면 비우고 종료일 입력)"><input name="start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="갱신 주기 (년)"><input name="years" type="number" min="1" max="100" value={years} onChange={(e) => setYears(e.target.value)} required /></Field>
        <Field label="종료일 (직접 지정할 때만 입력)"><input name="end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      {preview && <div className="info"><strong>종료일 {preview.end}</strong><Schedule dates={preview.notices} /></div>}
    </Form>
  </>;
}

function Schedule({ dates }) {
  return <ul className="compact-list">{Object.entries(dates).map(([type, date]) => <li key={type}>{type} · {date} 10:00 KST</li>)}</ul>;
}

// N01: 미갱신 사유 목록. 기타는 설명을 입력한다.
const reasonCodes = ["가격", "타사 전환", "사용 종료", "예산", "기타"];
const reasonLabel = (row) => row.not_renew_reason_code
  ? row.not_renew_reason_code === "기타" && row.not_renew_reason ? `기타: ${row.not_renew_reason}` : row.not_renew_reason_code
  : row.not_renew_reason || "—";

// N01: 이전 기록과 비교해 바뀐 항목을 보여준다. 같은 회차의 바로 앞 기록이 비교 대상이다.
function changedFields(row, previous) {
  if (!previous) return "최초 기록";
  const fields = [];
  if (row.response !== previous.response) fields.push(`응답 ${previous.response} → ${row.response}`);
  if (reasonLabel(row) !== reasonLabel(previous)) fields.push("사유");
  if ((row.memo ?? "") !== (previous.memo ?? "")) fields.push("메모");
  if ((row.channel ?? "") !== (previous.channel ?? "")) fields.push("전달 방식");
  if ((row.agreed_start_at ?? "") !== (previous.agreed_start_at ?? "") || (row.agreed_end_at ?? "") !== (previous.agreed_end_at ?? "")) {
    fields.push("협의 기간");
  }
  return fields.join(", ") || "—";
}

function ProgressForm({ contract: c, data, change }) {
  const [response, setResponse] = useState(c.response);
  const [reasonCode, setReasonCode] = useState(c.reasonCode ?? "");
  return <Form text="진행 기록 저장" onSave={(v) => change("recordProgress", c.id, {
    response: v.response, reasonCode: v.reasonCode ?? null, reasonText: v.reasonText ?? null, memo: v.memo,
    nextContact: v.nextContact, salesRepId: v.salesRepId, channel: v.channel, agreedStart: v.start, agreedEnd: v.end,
  })}>
    <div className="field-grid">
      <Field label="고객 응답"><select name="response" value={response} onChange={(e) => setResponse(e.target.value)}>
        <option>미확인</option><option>갱신</option><option>미갱신</option></select></Field>
      {response === "미갱신" && <Field label="미갱신 사유"><select name="reasonCode" value={reasonCode} required
        onChange={(e) => setReasonCode(e.target.value)}><option value="">선택</option>
        {reasonCodes.map((code) => <option key={code}>{code}</option>)}</select></Field>}
      {response === "미갱신" && reasonCode === "기타" &&
        <Field label="기타 사유 설명" name="reasonText" defaultValue={c.reasonText ?? ""} required />}
      <Field label="다음 연락일" name="nextContact" type="date" defaultValue={c.nextContact ?? ""} />
      <Field label="담당 영업자"><select name="salesRepId" defaultValue={c.salesRepId ?? ""}>
        <option value="">미지정</option>
        {(data.salesReps ?? []).map((rep) => <option key={rep.id} value={rep.id}>{rep.name} ({rep.email})</option>)}
      </select></Field>
      <Field label="전달 방식"><select name="channel" defaultValue={c.channel ?? ""}><option value="">선택</option>
        <option>메일</option><option>유선</option><option>기타</option></select></Field>
      <Field label="협의된 시작일" name="start" type="date" defaultValue={c.agreedStart ?? ""} />
      <Field label="협의된 종료일" name="end" type="date" defaultValue={c.agreedEnd ?? ""} />
    </div>
    <Field label="메모"><textarea name="memo" rows="3" defaultValue={c.memo ?? ""} /></Field>
    <p className="muted">응답, 사유, 메모를 바꾸면 이전 내용은 아래 "변경 이력"에 남습니다.</p>
  </Form>;
}

export function ContractDetail({ contract: c, data, go, change }) {
  const active = c.status === "진행 중";
  const history = c.responses.map((row, index) => ({
    row, previous: c.responses.slice(index + 1).find((older) => older.term_id === row.term_id),
  }));
  return <>
    <Heading title={c.product} detail={`${c.vendor} · ${c.customer} · ${c.account ?? "대표 계정 미입력"}`}>
      <div className="actions"><button onClick={() => go("list")}>계약 목록</button>
        <button onClick={() => go("prep", { id: c.id })}>갱신 준비 자료</button>
        {active ? <><button onClick={() => go("edit", { id: c.id })}>계약 수정</button>
          <button className="primary" onClick={() => go("add", { id: c.id })}>추가 라이선스 등록</button></>
          : <button className="primary" onClick={() => go("revive", { id: c.id })}>종료 계약 되살리기</button>}</div>
    </Heading>
    <div className="metrics detail-metrics">
      <article><span>현재 회차</span><strong>{c.termNo}회차</strong><small>{c.start ?? "시작일 미입력"} ~ {c.end}</small></article>
      <article><span>계약 상태</span><Badge>{c.status}</Badge><small>{c.route} · {c.source}{c.marketplaceNo ? ` ${c.marketplaceNo}` : ""}</small></article>
      <article><span>응답</span><Badge round>{c.response}</Badge><small>담당 {c.salesName ?? "미지정"}</small></article>
      <article><span>다음 연락일</span><strong>{c.nextContact ?? "—"}</strong><small>라이선스 {c.quantity}개</small></article>
    </div>
    <div className="split">
      <section className="panel">
        <h2>갱신 진행 기록</h2>
        <p className="muted">수신 {c.to ?? "미입력"} · 참조 {c.cc ?? "미지정"}</p>
        {active && <ProgressForm contract={c} data={data} change={change} />}
        {active && <div className="actions">
          <button disabled={c.excluded || !c.mail.some((n) => n.term_id === c.termId && n.notice_type.startsWith("D-15") && n.send_status === "예정")}
            onClick={() => void change("excludeReminder", c.id)}>D-15 리마인드 제외</button>
          <button className="primary" onClick={() => go("renew", { id: c.id })}>갱신 처리</button>
        </div>}
      </section>
      <div className="stack">
        <section className="panel"><h2>안내 및 알림 이력</h2><Grid headers={["회차", "유형", "예정일", "결과"]} rows={c.mail.map((n) => ({
          id: n.id, cells: [n.term_no, n.notice_type, n.scheduled_date, <Badge>{n.send_status}</Badge>],
        }))} /></section>
        <section className="panel"><h2>라이선스 구성</h2><Grid headers={["구분", "시작일", "수량", "종료일"]} rows={c.licenses.map((l) => ({
          id: l.id, cells: [l.is_additional ? "추가" : "최초", l.added_at ?? "—", l.quantity, c.end],
        }))} /></section>
      </div>
    </div>
    <section className="panel spaced"><h2>갱신 회차</h2><Grid headers={["회차", "시작일", "종료일", "이전 구매가", "상태"]} rows={c.terms.map((t) => ({
      id: t.id, cells: [t.term_no, t.start_at ?? "—", t.end_at,
        t.purchase_price === null ? "미입력" : `${t.purchase_price.toLocaleString("ko-KR")}원`, <Badge>{t.status}</Badge>],
    }))} /></section>
    <section className="panel spaced"><h2>변경 이력 (응답 · 사유 · 메모)</h2>
      <Grid headers={["기록 일시", "회차", "응답", "미갱신 사유", "메모", "바뀐 항목"]} rows={history.map(({ row, previous }) => ({
        id: row.id, cells: [stamp(row.recorded_at), row.term_no, <Badge round>{row.response}</Badge>, reasonLabel(row),
          row.memo || "—", changedFields(row, previous)],
      }))} empty="아직 기록이 없습니다." /></section>
    <section className="panel spaced"><h2>상태 변경 이력</h2><Grid headers={["처리", "사유", "기록 일시"]} rows={c.history.map((h) => ({
      id: h.id, cells: [h.action, h.reason ?? "—", stamp(h.acted_at)],
    }))} /></section>
  </>;
}
export function TermAction({ kind, contract: c, data, change, go }) {
  const back = () => go("detail", { id: c.id });
  const heading = { add: "추가 라이선스 등록", renew: "갱신 처리", revive: "종료 계약 되살리기" }[kind];
  const save = async (action, ...args) => { await change(action, ...args); back(); };
  const last = c.responses.find((row) => row.term_id === c.termId);
  const [start, setStart] = useState(last?.agreed_start_at || c.end);
  const [end, setEnd] = useState(last?.agreed_end_at || "");
  const [calculated, setCalculated] = useState("");
  useEffect(() => {
    if (kind !== "renew" || !start) return;
    let obsolete = false;
    run("preview", start, c.years, "").then((value) => { if (!obsolete) setCalculated(value.end); }).catch(() => {});
    return () => { obsolete = true; };
  }, [kind, start, c.years]);
  return <>
    <Heading title={heading} detail={`${c.customer} · ${c.product} · ${c.termNo}회차`}><button onClick={back}>돌아가기</button></Heading>
    {kind === "add" && <Form className="panel form-panel" text="추가 등록" onSave={(v) => save("addLicense", c.id, v.date, Number(v.quantity))}>
      <p className="info">추가 라이선스도 현재 회차와 같은 {c.end}에 종료됩니다.</p>
      <div className="field-grid">
        <Field label="추가 날짜" type="date" name="date" min={c.start} max={c.end} defaultValue={data.today >= c.start && data.today < c.end ? data.today : c.start} required />
        <Field label="추가 수량" type="number" min="1" name="quantity" defaultValue="1" required />
      </div>
    </Form>}
    {kind === "renew" && <div className="stack">
      {c.response === "갱신" && <Form className="panel form-panel" text="갱신 완료 및 다음 회차 생성" onSave={(v) =>
        save("renew", c.id, v.start, v.end || calculated, Number(v.quantity), v.ordered === "on", v.issued === "on")}>
        <h2>발주 확인 및 갱신 완료 등록</h2>
        <label className="check"><input type="checkbox" name="ordered" required /> 벤더 발주 확인</label>
        <label className="check"><input type="checkbox" name="issued" required /> 라이선스 발급 확인</label>
        <div className="field-grid">
          <Field label="다음 회차 시작일"><input type="date" name="start" required value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label={`다음 회차 종료일 · 자동 계산 ${calculated || "—"}`}><input type="date" name="end" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          <Field label="다음 회차 수량" name="quantity" type="number" min="1" defaultValue={c.quantity} required />
        </div>
      </Form>}
      {c.response === "미갱신" && <Form className="panel form-panel" text="계약 종료" onSave={(v) => save("close", c.id, v.reason, v.confirmed === "on")}>
        <h2>미갱신 종료</h2>
        <Field label="종료 사유" name="reason" defaultValue={c.reasonCode === "기타" ? c.reasonText ?? "" : c.reasonCode ?? ""} required />
        <label className="check"><input type="checkbox" name="confirmed" required /> 이 회차의 종료를 확인했습니다.</label>
      </Form>}
      {c.response === "미확인" && <p className="info">계약 상세에서 고객 응답을 기록한 뒤 갱신 또는 종료를 처리합니다.</p>}
    </div>}
    {kind === "revive" && <Form className="panel form-panel" text="되살리기" disabled={!c.reviveUntil || data.today > c.reviveUntil}
      onSave={async (v) => { await change("revive", c.id, v.reason, v.resume === "on"); go("renew", { id: c.id }); }}>
      <p className="info">종료 처리일 {dateOnly(c.closedAt)} · 되살리기 기한 {c.reviveUntil ?? "—"}</p>
      <Field label="되살리는 사유" name="reason" required />
      <label className="check"><input type="checkbox" name="resume" /> 종료로 취소된 미발송 일정 다시 확인</label>
    </Form>}
  </>;
}
