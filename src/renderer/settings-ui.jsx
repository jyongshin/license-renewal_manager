import { useEffect, useState } from "react";
import { api, Field, Form, Grid, Heading, message, run } from "./common.jsx";

function MailSettings({ presentation }) {
  const [settings, setSettings] = useState(null);
  const [mode, setMode] = useState("file");
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    api.getMail().then((value) => { setSettings(value); setMode(value.mode); }).catch((e) => setFeedback(message(e)));
  }, []);
  if (!settings) return <p className="info">{feedback || "메일 설정을 불러오는 중입니다."}</p>;
  return <section className="panel">
    <h2>메일 발송</h2>
    <Form text="메일 설정 저장" onSave={async (input) => {
      const { password = "", ...value } = input;
      const updated = await api.saveMail({
        ...settings, ...value, customerEnabled: value.customerEnabled === "on", internalEnabled: value.internalEnabled === "on",
      }, password);
      setSettings(updated);
      setFeedback("메일 설정을 저장했습니다.");
    }}>
      <div className="field-grid">
        <Field label="방식"><select name="mode" value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="file">파일 출력</option>{!presentation && <><option value="outlook">Outlook(클래식) 초안</option>
            <option value="smtp">SMTP</option><option value="ews">EWS</option></>}
        </select></Field>
        <Field label={mode === "outlook" ? "Outlook에 로그인된 회사 주소" : "보내는 회사 주소"} name="from" type="email"
          defaultValue={settings.from} required={mode === "outlook"} />
        {mode === "outlook" && <p className="muted">N07 · 메일을 보내지 않고 관리자 Outlook 임시 보관함에 초안만 만듭니다.
          내용을 확인한 뒤 Outlook에서 직접 보내 주세요. 보낸 편지함을 확인해 발송 이력을 '발송 확인'으로 바꿉니다. 비밀번호는 받지 않습니다.</p>}
        {mode === "file" && <Field label="파일 출력 폴더" name="directory" defaultValue={settings.directory} placeholder={settings.defaultDirectory} />}
        {mode === "smtp" && <>
          <Field label="SMTP 서버" name="host" defaultValue={settings.host} required />
          <Field label="포트" name="port" type="number" min="1" max="65535" defaultValue={settings.port} required />
          <Field label="보안"><select name="tls" defaultValue={settings.tls}><option value="starttls">STARTTLS</option><option value="implicit">TLS</option></select></Field>
        </>}
        {(mode === "smtp" || mode === "ews") && <>
          <Field label="인증 계정" name="user" defaultValue={settings.user} required />
          <Field label="비밀번호" name="password" type="password" autoComplete="new-password" placeholder={settings.hasPassword ? "저장된 비밀번호 사용" : ""} />
          <Field label={mode === "ews" ? "EWS 주소" : "반송 확인용 EWS 주소"} name="ewsUrl" type="url" defaultValue={settings.ewsUrl} required={mode === "ews"} />
          <Field label="EWS 인증 방식"><select name="ewsAuth" defaultValue={settings.ewsAuth}><option value="ntlm">NTLM</option><option value="basic">Basic over HTTPS</option></select></Field>
        </>}
      </div>
      {!presentation && <fieldset className="switches">
        <legend>자동 발송 (기본값: 꺼짐)</legend>
        <p className="muted">메일을 보내지 않아도 모든 기능이 동작합니다. 스위치를 켜면 켠 시각 이후 일정부터 발송하며, 이미 예정 시각이 지난 메일은 보내지 않습니다.
          {mode === "outlook" && " Outlook 방식에서는 스위치를 켜면 발송 대신 초안을 만듭니다."}</p>
        <label className="check"><input name="internalEnabled" type="checkbox" defaultChecked={settings.internalEnabled} />
          {" "}영업담당자 내부 메일 자동 발송 (D-15 사전 공유, D-10 알림)
          {settings.internalEnabledAt && <small> · {settings.internalEnabledAt} 켬</small>}</label>
        <label className="check"><input name="customerEnabled" type="checkbox" defaultChecked={settings.customerEnabled} />
          {" "}고객 메일 자동 발송 (D-30 안내, D-15 리마인드 · 사내 검토 후 사용)
          {settings.customerEnabledAt && <small> · {settings.customerEnabledAt} 켬</small>}</label>
      </fieldset>}
    </Form>
    {mode !== settings.mode && <p className="error">방식을 바꾼 뒤 아직 저장하지 않았습니다. 먼저 "메일 설정 저장"을 눌러 주세요.
      테스트는 저장된 방식({settings.mode === "outlook" ? "Outlook 초안" : settings.mode === "file" ? "파일 출력" : settings.mode.toUpperCase()})으로 실행됩니다.</p>}
    <Form className="subform" disabled={mode !== settings.mode} text={mode === "outlook" ? "테스트 초안 만들기" : "테스트 메일 보내기"} onSave={async (v) => {
      const result = await api.testMail(v.recipient);
      setFeedback(result.status === "accepted" ? result.draft ? "Outlook 임시 보관함에 테스트 초안을 만들었습니다. 보내지 않았습니다."
        : result.path ? `메일 파일 저장 · ${result.path}` : "서버에서 테스트 메일을 접수했습니다." : result.reason);
    }}><Field label="테스트 수신 주소" name="recipient" type="email" placeholder="name@company.example" required /></Form>
    {feedback && <p className="info" role="status">{feedback}</p>}
  </section>;
}

export function Settings({ data, change, refresh }) {
  const [runtime, setRuntime] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [recovery, setRecovery] = useState("");
  useEffect(() => { void api.getStatus().then(setRuntime).catch((e) => setFeedback(message(e))); }, []);
  async function action(name) {
    try {
      const value = await run(name);
      await refresh();
      if (name === "backup") setFeedback(value ? `백업 파일 · ${value}` : "먼저 백업 폴더를 설정해 주세요.");
    } catch (error) { setFeedback(message(error)); }
  }
  return <>
    <Heading title="설정" detail="메일, 백업, 실행 옵션 및 벤더별 기본 담당자를 관리합니다." />
    <div className="stack">
      <MailSettings presentation={data.presentation} />
      <section className="panel"><h2>벤더 및 영업담당자</h2>
        <Grid headers={["벤더", "솔루션", "기본 영업담당자", "이메일"]} rows={data.catalog.map((c, i) => ({
          id: i, cells: [c.vendor, c.product, c.salesName ?? "—", c.email ?? "—"],
        }))} />
        <Form text="벤더·제품·담당자 저장" onSave={(v) => change("saveCatalog", v.vendor, v.product, v.name, v.email)}>
          <div className="field-grid">
            <Field label="벤더" name="vendor" required /><Field label="제품" name="product" required />
            <Field label="기본 영업담당자" name="name" required /><Field label="이메일" name="email" type="email" required />
          </div>
        </Form>
      </section>
      {!data.presentation && <>
        <section className="panel"><h2>Windows 실행 설정</h2>
          <label className="check"><input type="checkbox" checked={runtime?.autoStart ?? false} disabled={!runtime?.autoStartAvailable}
            onChange={async (e) => {
              try {
                const autoStart = await api.setAutoStart(e.target.checked);
                setRuntime({ ...runtime, autoStart });
              } catch (error) { setFeedback(message(error)); }
            }} /> Windows 시작 시 자동 실행</label>
          <Form className="subform" text={data.lockEnabled ? "실행 비밀번호 변경" : "실행 비밀번호 설정"} onSave={async (v) => {
            setRecovery(await change("setPassword", v.password));
          }}><Field label="새 실행 비밀번호 (8자 이상)" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={256} required /></Form>
          {data.lockEnabled && <button onClick={() => void change("disablePassword").catch(() => {})}>실행 비밀번호 끄기</button>}
          {recovery && <p className="info">새 일회용 복구 코드 <code>{recovery}</code> · 앱 밖에 보관하세요.</p>}
        </section>
        <section className="panel"><h2>백업 및 복원</h2>
          <p className="muted">{data.backupFolder || "백업 폴더가 설정되지 않았습니다."}</p>
          <div className="actions"><button onClick={() => void action("chooseBackupFolder")}>백업 폴더 선택</button>
            <button onClick={() => void action("backup")}>지금 백업</button>
            <button onClick={() => void action("restore")}>백업에서 복원</button></div>
          {feedback && <p className="info" role="status">{feedback}</p>}
        </section>
      </>}
    </div>
  </>;
}

export function Unlock({ onUnlock }) {
  const [recovery, setRecovery] = useState(false);
  const [newCode, setNewCode] = useState("");
  return <main className="unlock-shell">
    <Heading title="라이선스 갱신 관리" detail="실행 비밀번호를 입력해 주세요." />
    {newCode ? <section className="panel"><h2>비밀번호를 변경했습니다.</h2>
      <p className="info">새 일회용 복구 코드 <code>{newCode}</code></p>
      <button className="primary" onClick={onUnlock}>계속</button></section> :
      <Form className="panel" text={recovery ? "복구 및 비밀번호 변경" : "잠금 해제"} onSave={async (v) => {
        if (recovery) { setNewCode(await api.lock("recover", v.code, v.password)); return; }
        if (!await api.lock("unlock", v.password)) throw new Error("비밀번호가 일치하지 않습니다.");
        onUnlock();
      }}>
        {recovery && <Field label="일회용 복구 코드" name="code" required />}
        <Field label={recovery ? "새 실행 비밀번호" : "실행 비밀번호"} name="password" type="password" autoComplete={recovery ? "new-password" : "current-password"} required />
        <button type="button" onClick={() => setRecovery(!recovery)}>{recovery ? "비밀번호 입력으로 돌아가기" : "복구 코드 사용"}</button>
      </Form>}
  </main>;
}
