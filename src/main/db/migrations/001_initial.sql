-- 날짜는 YYYY-MM-DD, 일시는 YYYY-MM-DD HH:MM:SS 형식의 KST로 저장한다.
CREATE TABLE Vendor (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL
) STRICT;

CREATE TABLE Solution (
    id INTEGER PRIMARY KEY,
    vendor_id INTEGER NOT NULL REFERENCES Vendor(id),
    name TEXT NOT NULL
) STRICT;

CREATE TABLE Party (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    party_type TEXT NOT NULL CHECK (party_type IN ('파트너사', '고객사'))
) STRICT;

CREATE TABLE Contact (
    id INTEGER PRIMARY KEY,
    party_id INTEGER NOT NULL REFERENCES Party(id),
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    CHECK (is_default = 0 OR is_active = 1),
    UNIQUE (id, party_id)
) STRICT;

CREATE UNIQUE INDEX contact_one_default_per_party
    ON Contact(party_id) WHERE is_default = 1;

CREATE TABLE SalesRep (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
) STRICT;

CREATE TABLE VendorSalesRep (
    vendor_id INTEGER NOT NULL REFERENCES Vendor(id),
    sales_rep_id INTEGER NOT NULL REFERENCES SalesRep(id),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    PRIMARY KEY (vendor_id, sales_rep_id)
) STRICT;

CREATE UNIQUE INDEX vendor_one_default_sales_rep
    ON VendorSalesRep(vendor_id) WHERE is_default = 1;

-- P08: 같은 날짜의 휴일은 한 번만 등록한다.
CREATE TABLE Holiday (
    id INTEGER PRIMARY KEY,
    holiday_date TEXT NOT NULL UNIQUE CHECK (date(holiday_date, '+0 days') IS holiday_date),
    name TEXT NOT NULL,
    holiday_type TEXT NOT NULL CHECK (holiday_type IN ('공휴일', '임시공휴일', '회사 휴일'))
) STRICT;

-- 메일 계정 비밀번호는 Windows 보호 저장소에 별도로 보관한다.
CREATE TABLE AppSetting (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;

-- P20, P21: 엑셀 등록 이력을 보관한다.
CREATE TABLE ImportBatch (
    id INTEGER PRIMARY KEY,
    file_name TEXT NOT NULL,
    row_count INTEGER NOT NULL CHECK (row_count > 0),
    uploaded_at TEXT NOT NULL CHECK (datetime(uploaded_at, '+0 seconds') IS uploaded_at),
    status TEXT NOT NULL DEFAULT '등록 완료' CHECK (status IN ('등록 완료', '되돌림'))
) STRICT;

CREATE TABLE Contract (
    id INTEGER PRIMARY KEY,
    solution_id INTEGER NOT NULL REFERENCES Solution(id),
    representative_account TEXT NOT NULL
        CHECK (length(representative_account) > 0 AND representative_account = trim(representative_account)),
    recipient_party_id INTEGER NOT NULL REFERENCES Party(id),
    to_contact_id INTEGER NOT NULL,
    sales_rep_id INTEGER NOT NULL REFERENCES SalesRep(id),
    end_customer_id INTEGER NOT NULL REFERENCES Party(id),
    route_type TEXT NOT NULL CHECK (route_type IN ('파트너사 경유', '직접 계약')),
    renewal_years INTEGER NOT NULL DEFAULT 1 CHECK (renewal_years > 0),
    status TEXT NOT NULL DEFAULT '진행 중' CHECK (status IN ('진행 중', '종료')),
    source TEXT NOT NULL CHECK (source IN ('직접 등록', '엑셀 일괄 등록')),
    import_batch_id INTEGER REFERENCES ImportBatch(id),
    -- P05: 직접 계약은 고객사에 보내고, To는 수신 대상 소속 담당자다.
    CHECK (route_type <> '직접 계약' OR recipient_party_id = end_customer_id),
    CHECK ((source = '엑셀 일괄 등록') = (import_batch_id IS NOT NULL)),
    FOREIGN KEY (to_contact_id, recipient_party_id) REFERENCES Contact(id, party_id)
) STRICT;

-- P21: 계정과 제품으로 찾은 후보를 기간과 함께 비교한다. 고객사명으로 유일성을 강제하지 않는다.
CREATE INDEX contract_import_lookup ON Contract(solution_id, representative_account);

CREATE TABLE ContractTerm (
    id INTEGER PRIMARY KEY,
    contract_id INTEGER NOT NULL REFERENCES Contract(id),
    term_no INTEGER NOT NULL CHECK (term_no > 0),
    start_at TEXT NOT NULL CHECK (date(start_at, '+0 days') IS start_at),
    end_at TEXT NOT NULL CHECK (date(end_at, '+0 days') IS end_at),
    status TEXT NOT NULL DEFAULT '진행 중' CHECK (status IN ('진행 중', '갱신 완료', '미갱신 종료')),
    reminder_excluded INTEGER NOT NULL DEFAULT 0 CHECK (reminder_excluded IN (0, 1)),
    CHECK (start_at < end_at),
    UNIQUE (contract_id, term_no),
    UNIQUE (id, contract_id)
) STRICT;

CREATE UNIQUE INDEX contract_term_one_active
    ON ContractTerm(contract_id) WHERE status = '진행 중';
CREATE INDEX contract_term_import_lookup ON ContractTerm(contract_id, end_at, start_at);

-- P07, P11: 기간 중 추가분은 회차의 종료일을 공유하고 수량만 따로 기록한다.
CREATE TABLE License (
    id INTEGER PRIMARY KEY,
    term_id INTEGER NOT NULL REFERENCES ContractTerm(id),
    is_additional INTEGER NOT NULL DEFAULT 0 CHECK (is_additional IN (0, 1)),
    added_at TEXT NOT NULL CHECK (date(added_at, '+0 days') IS added_at),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    import_batch_id INTEGER REFERENCES ImportBatch(id)
) STRICT;

CREATE INDEX license_by_term ON License(term_id);

-- P02, P04, P08, P09: 일정은 KST 영업일 기준이며 수신처와 결과는 발송 이력에 남긴다.
CREATE TABLE RenewalNotice (
    id INTEGER PRIMARY KEY,
    term_id INTEGER NOT NULL REFERENCES ContractTerm(id),
    notice_type TEXT NOT NULL CHECK (notice_type IN ('D-30 안내', 'D-15 리마인드', 'D-10 알림')),
    scheduled_date TEXT NOT NULL CHECK (date(scheduled_date, '+0 days') IS scheduled_date),
    sent_at TEXT CHECK (datetime(sent_at, '+0 seconds') IS sent_at),
    sent_to TEXT,
    sent_cc TEXT,
    send_status TEXT NOT NULL DEFAULT '예정'
        CHECK (send_status IN ('예정', '발송 중', '성공', '실패', '취소', '건너뜀')),
    is_delayed INTEGER NOT NULL DEFAULT 0 CHECK (is_delayed IN (0, 1)),
    fail_reason TEXT,
    retry_of_id INTEGER,
    CHECK (retry_of_id IS NULL OR retry_of_id <> id),
    UNIQUE (id, term_id),
    UNIQUE (id, term_id, notice_type),
    FOREIGN KEY (retry_of_id, term_id, notice_type) REFERENCES RenewalNotice(id, term_id, notice_type)
) STRICT;

-- P07, P10, P15: 회차·단계별 원본 일정은 한 건이다. 수동 재발송은 원본을 참조한다.
CREATE UNIQUE INDEX renewal_notice_one_original_per_stage
    ON RenewalNotice(term_id, notice_type) WHERE retry_of_id IS NULL;
CREATE INDEX renewal_notice_due ON RenewalNotice(scheduled_date) WHERE send_status = '예정';

-- P04, S02: 최초 발송을 포함한 최대 3회와 반송 대조용 메일 식별자를 기록한다.
CREATE TABLE MailAttempt (
    id INTEGER PRIMARY KEY,
    notice_id INTEGER NOT NULL REFERENCES RenewalNotice(id),
    attempt_no INTEGER NOT NULL CHECK (attempt_no BETWEEN 1 AND 3),
    started_at TEXT NOT NULL CHECK (datetime(started_at, '+0 seconds') IS started_at),
    finished_at TEXT CHECK (datetime(finished_at, '+0 seconds') IS finished_at),
    result TEXT NOT NULL DEFAULT '발송 중' CHECK (result IN ('발송 중', '접수', '연결 실패', '실패')),
    failure_reason TEXT,
    internet_message_id TEXT,
    CHECK (finished_at IS NULL OR finished_at >= started_at),
    CHECK ((result = '발송 중') = (finished_at IS NULL)),
    UNIQUE (notice_id, attempt_no)
) STRICT;

CREATE INDEX mail_attempt_by_message_id ON MailAttempt(internet_message_id);

-- P01, P13, P14: 관리자가 전달받은 응답과 협의 기간을 회차에 기록한다.
CREATE TABLE ResponseLog (
    id INTEGER PRIMARY KEY,
    term_id INTEGER NOT NULL REFERENCES ContractTerm(id),
    response TEXT NOT NULL CHECK (response IN ('갱신', '미갱신', '미확인')),
    channel TEXT CHECK (channel IN ('메일', '유선', '기타')),
    relayed_by_id INTEGER REFERENCES SalesRep(id),
    agreed_start_at TEXT CHECK (date(agreed_start_at, '+0 days') IS agreed_start_at),
    agreed_end_at TEXT CHECK (date(agreed_end_at, '+0 days') IS agreed_end_at),
    not_renew_reason TEXT,
    memo TEXT,
    recorded_at TEXT NOT NULL CHECK (datetime(recorded_at, '+0 seconds') IS recorded_at),
    CHECK (agreed_start_at < agreed_end_at)
) STRICT;

CREATE INDEX response_log_by_term ON ResponseLog(term_id, recorded_at, id);

CREATE TABLE RenewalRecord (
    id INTEGER PRIMARY KEY,
    contract_id INTEGER NOT NULL,
    term_id INTEGER NOT NULL UNIQUE,
    next_term_id INTEGER NOT NULL UNIQUE,
    ordered_at TEXT NOT NULL CHECK (datetime(ordered_at, '+0 seconds') IS ordered_at),
    issued_at TEXT NOT NULL CHECK (datetime(issued_at, '+0 seconds') IS issued_at),
    recorded_at TEXT NOT NULL CHECK (datetime(recorded_at, '+0 seconds') IS recorded_at),
    CHECK (term_id <> next_term_id),
    FOREIGN KEY (term_id, contract_id) REFERENCES ContractTerm(id, contract_id),
    FOREIGN KEY (next_term_id, contract_id) REFERENCES ContractTerm(id, contract_id)
) STRICT;

-- P16, P17: 계약 종료와 되살리기 시점을 보관한다.
CREATE TABLE StatusHistory (
    id INTEGER PRIMARY KEY,
    contract_id INTEGER NOT NULL,
    term_id INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('갱신 완료', '종료', '되살리기')),
    reason TEXT,
    acted_at TEXT NOT NULL CHECK (datetime(acted_at, '+0 seconds') IS acted_at),
    FOREIGN KEY (term_id, contract_id) REFERENCES ContractTerm(id, contract_id)
) STRICT;

CREATE INDEX status_history_by_contract ON StatusHistory(contract_id, acted_at, id);

-- P04, P08, P09, P10, S01: 휴일 미등록은 앱 단위이며 나머지 알림은 회차에 연결한다.
CREATE TABLE AdminAlert (
    id INTEGER PRIMARY KEY,
    contract_id INTEGER,
    term_id INTEGER,
    notice_id INTEGER,
    alert_type TEXT NOT NULL CHECK (alert_type IN ('발송 실패', 'D-10', 'D-15 전날', '휴일 미등록', '지연 발송')),
    created_at TEXT NOT NULL CHECK (datetime(created_at, '+0 seconds') IS created_at),
    resolved_at TEXT CHECK (datetime(resolved_at, '+0 seconds') IS resolved_at),
    CHECK (
        (alert_type = '휴일 미등록' AND contract_id IS NULL AND term_id IS NULL AND notice_id IS NULL)
        OR (alert_type <> '휴일 미등록' AND contract_id IS NOT NULL AND term_id IS NOT NULL)
    ),
    CHECK (alert_type <> '발송 실패' OR notice_id IS NOT NULL),
    FOREIGN KEY (term_id, contract_id) REFERENCES ContractTerm(id, contract_id),
    FOREIGN KEY (notice_id, term_id) REFERENCES RenewalNotice(id, term_id)
) STRICT;

CREATE INDEX admin_alert_unresolved ON AdminAlert(created_at) WHERE resolved_at IS NULL;
