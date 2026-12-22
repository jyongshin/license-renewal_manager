-- N01, N03: 갱신 진행 기록과 마켓플레이스 엑셀 대조에 필요한 항목을 추가한다.
-- NOT NULL 제약을 풀거나 CHECK를 바꾸려면 표를 새로 만들어 옮겨야 한다(SQLite 제약).
-- 이 파일은 외래 키 검사를 끈 트랜잭션 안에서 실행되고, 커밋 전에 foreign_key_check로 확인한다.

-- N03: 출처는 '마켓플레이스' 또는 '직접 등록'이다. 기존 엑셀 일괄 등록 계약은 '직접 등록'으로 옮긴다.
-- N03: 엑셀에 없는 정보(대표 계정, 수신 담당자)는 비워 둘 수 있다. 비어 있으면 N02 ④로 보여준다.
-- N01: 담당 영업자는 회차(ContractTerm)에 기록한다. 계약 표의 sales_rep_id는 회차로 옮기고 지운다.
CREATE TABLE Contract_new (
    id INTEGER PRIMARY KEY,
    solution_id INTEGER NOT NULL REFERENCES Solution(id),
    representative_account TEXT
        CHECK (representative_account IS NULL
               OR (length(representative_account) > 0 AND representative_account = trim(representative_account))),
    recipient_party_id INTEGER NOT NULL REFERENCES Party(id),
    to_contact_id INTEGER,
    end_customer_id INTEGER NOT NULL REFERENCES Party(id),
    route_type TEXT NOT NULL CHECK (route_type IN ('파트너사 경유', '직접 계약')),
    renewal_years INTEGER NOT NULL DEFAULT 1 CHECK (renewal_years > 0),
    status TEXT NOT NULL DEFAULT '진행 중' CHECK (status IN ('진행 중', '종료')),
    source TEXT NOT NULL CHECK (source IN ('마켓플레이스', '직접 등록')),
    -- N03: 마켓플레이스 계약 번호. 없으면 비운다. 있으면 같은 번호는 같은 계약이다.
    marketplace_contract_no TEXT
        CHECK (marketplace_contract_no IS NULL
               OR (length(marketplace_contract_no) > 0 AND marketplace_contract_no = trim(marketplace_contract_no))),
    import_batch_id INTEGER REFERENCES ImportBatch(id),
    -- P05: 직접 계약은 고객사에 보내고, To는 수신 대상 소속 담당자다.
    CHECK (route_type <> '직접 계약' OR recipient_party_id = end_customer_id),
    FOREIGN KEY (to_contact_id, recipient_party_id) REFERENCES Contact(id, party_id)
) STRICT;

INSERT INTO Contract_new (
    id, solution_id, representative_account, recipient_party_id, to_contact_id, end_customer_id,
    route_type, renewal_years, status, source, marketplace_contract_no, import_batch_id
)
SELECT id, solution_id, representative_account, recipient_party_id, to_contact_id, end_customer_id,
       route_type, renewal_years, status, '직접 등록', NULL, import_batch_id
FROM Contract;

-- N01: 회차마다 담당 영업자, 다음 연락일을 기록한다. 시작일은 엑셀에 없을 수 있어 비워 둘 수 있다.
-- N03: 마켓플레이스 엑셀의 이전 구매 가격을 회차에 보관한다.
CREATE TABLE ContractTerm_new (
    id INTEGER PRIMARY KEY,
    contract_id INTEGER NOT NULL REFERENCES Contract(id),
    term_no INTEGER NOT NULL CHECK (term_no > 0),
    start_at TEXT CHECK (date(start_at, '+0 days') IS start_at),
    end_at TEXT NOT NULL CHECK (date(end_at, '+0 days') IS end_at),
    status TEXT NOT NULL DEFAULT '진행 중' CHECK (status IN ('진행 중', '갱신 완료', '미갱신 종료')),
    reminder_excluded INTEGER NOT NULL DEFAULT 0 CHECK (reminder_excluded IN (0, 1)),
    sales_rep_id INTEGER REFERENCES SalesRep(id),
    next_contact_at TEXT CHECK (date(next_contact_at, '+0 days') IS next_contact_at),
    purchase_price INTEGER CHECK (purchase_price >= 0),
    CHECK (start_at IS NULL OR start_at < end_at),
    UNIQUE (contract_id, term_no),
    UNIQUE (id, contract_id)
) STRICT;

INSERT INTO ContractTerm_new (id, contract_id, term_no, start_at, end_at, status, reminder_excluded, sales_rep_id)
SELECT t.id, t.contract_id, t.term_no, t.start_at, t.end_at, t.status, t.reminder_excluded, c.sales_rep_id
FROM ContractTerm t JOIN Contract c ON c.id = t.contract_id;

-- P07, P11: 기간 중 추가분은 회차의 종료일을 공유하고 수량만 따로 기록한다.
-- N03: 시작일을 모르는 회차의 기본 라이선스는 추가일을 비워 둘 수 있다. 추가분은 날짜가 꼭 있어야 한다.
CREATE TABLE License_new (
    id INTEGER PRIMARY KEY,
    term_id INTEGER NOT NULL REFERENCES ContractTerm(id),
    is_additional INTEGER NOT NULL DEFAULT 0 CHECK (is_additional IN (0, 1)),
    added_at TEXT CHECK (date(added_at, '+0 days') IS added_at),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    import_batch_id INTEGER REFERENCES ImportBatch(id),
    CHECK (is_additional = 0 OR added_at IS NOT NULL)
) STRICT;

INSERT INTO License_new (id, term_id, is_additional, added_at, quantity, import_batch_id)
SELECT id, term_id, is_additional, added_at, quantity, import_batch_id FROM License;

DROP TABLE License;
DROP TABLE ContractTerm;
DROP TABLE Contract;
ALTER TABLE Contract_new RENAME TO Contract;
ALTER TABLE ContractTerm_new RENAME TO ContractTerm;
ALTER TABLE License_new RENAME TO License;

-- P21: 계정과 제품으로 찾은 후보를 기간과 함께 비교한다. 고객사명으로 유일성을 강제하지 않는다.
CREATE INDEX contract_import_lookup ON Contract(solution_id, representative_account);
-- N03: 마켓플레이스 계약 번호가 같으면 같은 계약이다.
CREATE UNIQUE INDEX contract_marketplace_no ON Contract(marketplace_contract_no)
    WHERE marketplace_contract_no IS NOT NULL;

CREATE UNIQUE INDEX contract_term_one_active
    ON ContractTerm(contract_id) WHERE status = '진행 중';
CREATE INDEX contract_term_import_lookup ON ContractTerm(contract_id, end_at, start_at);
-- N02: 다음 연락일이 오늘이거나 지난 회차를 찾는다.
CREATE INDEX contract_term_next_contact ON ContractTerm(next_contact_at)
    WHERE next_contact_at IS NOT NULL AND status = '진행 중';

CREATE INDEX license_by_term ON License(term_id);

-- N01: 미갱신 사유는 목록에서 고른다. 기타의 설명은 기존 not_renew_reason 칸에 둔다.
-- N01: ResponseLog는 응답, 사유, 메모를 바꿀 때마다 한 줄씩 쌓인다. 가장 최근 줄이 현재 값이고 이전 줄이 이력이다.
ALTER TABLE ResponseLog ADD COLUMN not_renew_reason_code TEXT
    CHECK (not_renew_reason_code IS NULL
           OR (response = '미갱신' AND not_renew_reason_code IN ('가격', '타사 전환', '사용 종료', '예산', '기타')));

-- N01: 예전에 자유 입력한 미갱신 사유는 '기타'와 원래 문장으로 옮긴다.
UPDATE ResponseLog SET not_renew_reason_code = '기타' WHERE response = '미갱신';
