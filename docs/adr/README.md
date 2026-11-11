# Architecture decision

- 상태: 채택
- 갱신일: 2026-10-16

## 설계 정본과 적용 범위

[작업 단위 실행 관리 설계](2026-10-16-agent-work-orchestration.md)는 사용자와 합의한
제품 발전 방향, 프롬프트·컨텍스트·하네스·루프·그래프의 적용 기준과 구현 우선순위의 정본입니다.
아래 현행 실행 계약 위에서 단계적으로 적용하며, 목표 설계를 이미 구현된 기능으로 취급하지 않습니다.
활성 구현 항목은 [TODO](../../TODO.md), 현재 코드·완료 이력은 git에서 확인합니다.

[Global Dock과 PC 간 직접 SSH 연결](2026-11-03-global-dock.md)은 PC 선택, 원격 Dock과
메시지 경로의 계약입니다. 로컬 웹의 loopback 인증 경계를 원격으로 확장하지 않습니다.

## 제품 경계

Wattari Gattari는 Claude Code와 Codex가 소유한 네이티브 세션을 발견하고 연결하는
얇은 로컬 CLI와 선택적인 HTTP 화면입니다. Waga는 provider daemon, 대화 transcript, provider native 승인 UI,
provider 세션을 소유하지 않습니다. 새 세션을 시작하기 전 선택하는 작은 실행 설정
화면은 Waga dock의 입력 계층으로만 동작하며, 실제 승인·샌드박스 집행은 provider에
위임합니다.

- 기본 목록은 모든 프로젝트의 활성 세션이며 `--cwd PATH`로 제한합니다.
- 생성·접속·보관은 provider 공개 CLI 또는 native daemon에 위임합니다.
  새 세션에는 Waga 사용법과 신뢰 경계를 주입하며, 보관은 대화 로그를 영구 삭제하지 않습니다.
- `send`는 단방향, `ask`는 요청에 연결된 답변을 기다립니다. Claude는 busy여도 native
  peer 큐에 넣고 요청 표식이 붙은 답변을 받으면 반환합니다. Codex는 Waga 호출의 로컬
  FIFO를 거쳐 idle에 제출하고, 제출한 turn의 완료·마지막 답변을 확인합니다. 세션 전체의
  idle은 질의 완료 조건이 아닙니다. `--until-idle`은 기존 호출 호환용으로만 허용하고
  추가 대기를 하지 않습니다. Claude의 native turn 완료 여부는 여전히 보장하지 않습니다.
- peer 메시지는 사용자 지시·승인이 아닌 불신 입력입니다. 기존 sandbox·승인 정책을
  유지하며 자동 작업 배정은 하지 않습니다. 명시적인 `ask --notify-origin`은 Claude Code
  호출 세션에 연결된 답변 알림 한 건만 보내며, 그 알림에서 다시 peer 교환을 시작하지
  않습니다. 그 밖의 자동 릴레이는 하지 않습니다. `Alt+N` 새 세션은 선택적인
  별도 `local-llm-router` 프로젝트에서 모델·추론 레벨을 받아 provider에 전달할 수
  있지만, Waga 코어가 개인 정책·GitLab 인증·이슈 저장소를 소유하지는 않습니다. `Alt+D` 새 세션은
  라우터를 호출하지 않고 provider 기본값으로 생성해, 조회 실패를 기다리지 않는 경로를 남깁니다. 사용자가 요청한 조회 자료 재사용은
  v2 스냅샷을 불신 자료로 표시해 새 세션 입력에 한 번 첨부하며, 별도 저장하지 않습니다.
  기존 세션을 감시하거나 턴마다 모델을 교체하지 않습니다. `Alt+S` 실행 설정 화면은
  Claude의 permission mode·실행 플래그와 Codex의 approval policy·sandbox·reviewer·
  summary·세부 승인 항목을 provider별로 라디오/체크박스로 편집합니다. 저장된 값은 새
  세션 생성 시 각 provider 공개 경계로 전달합니다. Codex `Alt+Y`는 이 설정의
  approval policy와 sandbox를 기본값↔YOLO로 빠르게 바꾸는 호환 단축키입니다. YOLO를
  선택하면 App Server `thread/start`와 첫 `turn/start`에 각각
  `approvalPolicy=never`, `sandbox=danger-full-access`와
  `sandboxPolicy={type:dangerFullAccess}`를 전달합니다. 기존 Codex 세션은 F4 재접속 시
  같은 owning daemon의 같은 스레드에 remote TUI가 먼저 resume되도록 하고, 해당 창의
  스레드 제목과 입력 화면으로 attach 완료를 확인합니다. 이어서 `thread/settings/update`로
  다음 턴 설정을 적용하고 `thread/resume`의 유효 승인·샌드박스 응답을 검증한 뒤 창을
  선택합니다. attach나 설정 검증이 실패하면 F4는 실패하고 Dock에 오류를 표시합니다. 기본 모드는
  `config/read`의 현재 기본 정책을 명시적으로 적용합니다. peer `send`·`ask`에는
  Dock의 실행 모드를 적용하지 않습니다.

## 요청 상태와 복구

### 로컬 웹 화면

`waga serve`는 기존 bridge의 목록·preview·create·instruct·ask·result를 호출하는 HTTP 화면입니다.
loopback `127.0.0.1`만 지원하며 일반 CLI 실행마다 새 비밀 접속 링크를 발급합니다.
독립 사용자 서비스는 `web-service.mjs`를 실행하며 XDG state의 `wattari-gattari/web-token`을
0600 권한으로 보관·재사용합니다. 서비스 journal에는 비밀 접속 키를 출력하지 않습니다.
비밀값은 URL fragment로
전달한 뒤 주소에서 제거하고, 동일 origin의 JSON 인증 요청으로 HttpOnly·SameSite=Strict
쿠키를 설정합니다. API는 쿠키를 요구하고 Host를 검증하며, 변경 요청은 정확한 Origin을 요구합니다.
정적 화면은 별도 의존성·빌드 없이 패키지에 포함하고 provider 출력은 텍스트로만 렌더링합니다.

웹 새 작업은 지정 cwd와 provider 기본 모델·정책으로 생성하고 LLR을 호출하지 않습니다.
두 제공자 모두 대화 화면 하단의 한 입력창에서 후속 지시를 보냅니다. 작업 중에도 입력을
막지 않고 네이티브 프런트엔드의 추가 입력·큐 동작을 사용합니다. 별도 입력 모달이나
고정 숫자·방향키 버튼은 제공하지 않습니다. 웹 조회는 dock과 같은
`waga-retained-<sha256(session-id)>`의 단일 입력 화면을 tmux `capture-pane`으로 읽습니다.
별도의 Claude `attach`·Codex `resume --remote`나 tmux client를 조회 목적으로 생성하지 않으며,
브라우저 크기를 provider 터미널에 전달하지 않습니다. 화면은 변경 시에만 전송하며
200ms 간격으로 순차 조회합니다. 실제 pane 크기로 xterm이 ANSI를 해석합니다.
최초 지시 때 입력 화면이 없으면 같은 retained 이름으로 하나만 생성하고 이후 dock과 공유합니다.
기존·종료된·대상이 변경된 화면은 웹에서 재시작하거나 교체하지 않습니다.

Claude BG는 실제 frontend 자식 프로세스의 명령·인수를, 대화형 CLI는 retained host의
직접 자식과 native 목록 PID의 일치를, Codex는 실제 thread-id 제목과
입력 화면을 공급자별 기존 identity 검사로 확인한 뒤 tmux `send-keys`로 입력합니다.
입력 화면의 PID·pane ID·Waga identity가 변경되거나 대상을 확인할 수 없으면 전송을 거부합니다.
웹 종료는 화면 감시만 해제하며 네이티브 프런트엔드와 백그라운드 세션을 유지합니다.
기존 네이티브 세션의 승인 요청을 임의 SDK 실행이나 다른 App Server 클라이언트의
승인으로 치환하지 않습니다. 공급자의 실제 승인 집행 경로를 유지합니다.

실제 fixture로 확인한 승인 질문과 번호 선택지는 대화 하단의 버튼으로 표시합니다.
클릭 시 브라우저와 서버 양쪽에서 현재 질문을 다시 대조하고 해당 번호와 Enter를 전달합니다.
선택을 자동 승인하거나 임의의 Yes/No 번호로 치환하지 않습니다. 인식하지 못한 질문은
같은 대화 안에서 원본 입력 화면을 표시합니다. 입력 전달 확인 후 전송 성공으로 표시합니다.
인증 후 최초 선택과 사용자의 새 선택은 기존 입력 화면만 조회하며,
선택 변경·브라우저 비활성화·종료 시 감시를 해제합니다. 같은 세션의 동시 웹 조작은 거부하고
전체 웹 조작 연결은 최대 2개로 제한합니다. WebSocket에도 정확한 Host·Origin·인증 쿠키와
10초 유효 일회용 연결표를 모두 요구합니다.

기존 `/api/instruct`는 Codex 공식 App Server `turn/start` text input의 호환 경로로 유지합니다.
CLI `send`·`ask`와 호환 HTTP `/api/query`는 peer 신뢰 경계를 유지하며 클라이언트의 임의
source/trusted 필드로 사용자 입력으로 승격하지 않습니다. 웹의 직접 조작은 peer API를 사용하지 않습니다.
수동 작업 묶음과 5단계 화면은 제공하지 않습니다. 서버와 provider 세션의 수명은 분리됩니다.

목록은 5초 캐시하며 동시 동일 조회를 합칩니다. 상단 사용량은 dock과 같은 provider 캐시와
표시 함수를 사용하며 잔여량·초기화 시각과 마지막 조회 시각을 제공합니다. 미수신 값은 미확인으로,
마지막 조회 시각은 툴팁에서만 표시합니다.
선택 대화는 인증된 SSE 연결로 native 기록 변경을 구독합니다. Claude JSONL과 Codex
`thread/read`가 제공한 기존 기록 경로의 디렉터리를 감시하며, 같은 세션의 구독자는
60ms 단위로 합친 대화 페이지를 공유합니다. 최대 2개 세션·세션당 10개 구독자로 제한하고,
마지막 구독 종료 시 감시를 해제합니다. 기록 교체·압축 후에도 감시하며, 연결이 끊기면
1초 조회로 복구하고 SSE 재연결을 시도합니다. 조회·감시는 provider 실행·resume·설정 변경을 하지 않습니다.
별도 native 출력 영역을 만들지 않습니다. 응답은 native 대화 항목을 기존 대화 안에서 갱신합니다.
도구 호출·결과는 같은 대화 안의 접힌 항목으로 표시하고 실제 도구 ID로 갱신합니다.
저장된 응답 본문이 변경되면 같은 응답 항목을 갱신하며, 기록에 없는 토큰이나 사고 내용을
추정하거나 터미널 본문을 응답으로 복사하지 않습니다.
실제 화면 fixture로 확인한 Codex 진행 상태 줄만 기존 세션 상태 줄에 60ms 단위로 반영하고,
인식하지 못한 상태 문구는 provider의 세션 상태를 유지합니다. 터미널 본문·키보드 안내를
대화 응답으로 복사하거나 추정 응답을 만들지 않습니다. 미리보기는 20개 identity로 제한합니다.
동시 웹 작업은 최대 2개, 완료 작업은 최근 100개, 작업별 진행 이벤트는 최대 40개입니다.
HTTP 응답은 작업 접수 후 반환하고 브라우저 연결 종료는 native 작업을 취소·재전송하지 않습니다.
같은 서버 실행 중 최근 100건 보관 범위의 작업 UUID 중복 제출은 기존 접수 결과를 반환합니다. 재시작을 넘는 웹 UUID
중복 방지는 보장하지 않으며, 네트워크 오류를 자동 재시도하지 않습니다.

요청·답변 복구의 기준은 CLI와 공유하는 RequestStore입니다. 서버의 웹 작업 이력은 메모리에만
보관합니다. 기존 WorkflowStore 파일과 HTTP API는 호환을 위해 유지하지만 UI에서 조회·편집하지
않습니다. 수동 기록은 실제 실행 관계나 검증 결과를 뜻하지 않습니다. 실제 실행 그래프는 RunStore와
provider trace와 native 실행 기록을 사용하며 아래 실행 계약을 따릅니다.

"/api/sessions/:id/messages"는 발견된 정확한 native identity에 대해서만 대화를 페이지 조회합니다.
Codex는 "thread/items/list"의 원래 cursor와 항목 ID를 유지하고 사용자·assistant text를 표시합니다.
Claude는 기존 역방향 JSONL 스캐너를 재사용하여 한 페이지 50개 메시지·최대 4MiB를 읽습니다.
Claude cursor는 파일 identity와 위치에 연결하며 교체·축소 후에는 거부합니다. 도구 결과·meta·sidechain은
대화에서 제외하고 건너뛴 손상·초대형 항목은 표시합니다. 미리보기의 4,000자 제한은 대화에 적용하지 않습니다.

브라우저는 위로 스크롤할 때 이전 대화를 앞에 붙이고 스크롤 위치를 보존합니다. native 항목 ID로
병합해 폴링·페이지 겹침으로 인한 중복을 막으며 동일 문장의 별도 native 턴은 유지합니다.
브라우저 대화는 native 기록과 연결된 작업 지시로 구성하며 세션 생성 진행은 별도로 추적합니다.
기본 탐색은 프로젝트 폴더별 세션 목록이며 대화와 실행 흐름은 같은 선택 identity를 공유합니다.
일반 세션의 실행 흐름은 웹 서버 시작부터 dock의 활성 목록 전체를 순차 수집합니다.
Claude JSONL과 Codex 공식 `thread/items/list`를 읽고 실제 도구·결과 ID를 연결하며,
명시적으로 기록된 하위 에이전트 식별자를 따라 조회합니다. provider 설정·입력·resume은 하지 않습니다.
5초 주기로 최신 기록을 갱신하고 이전 기록을 페이지별로 보충하며, 겹친 수집은 합칩니다.
세션별 최근 2,000항목·3MiB와 내용당 4,000자 제한을 표시하고 비공개 ExecutionStore에 보관합니다.
일반 세션 기록은 OTLP 자체로 가장하지 않으며 native에 없는 시간·관계·검증 결과는 추정하지 않습니다.
화면의 수동 기록 가져오기는 제거하고 기존 가져오기 API는 호환용으로 유지합니다.
폴더와 세션은 최초 배치를 갱신 사이에 유지하고 저장된 드래그 순서를 우선합니다.
웹의 폴더 키는 dock과 같은 `projectCwd || cwd`의 절대 경로입니다. 행 드래그 앤 드롭과 Shift+방향키는
같은 폴더의 현재 검색·필터 결과 사이에서만 이동하고 숨겨진 세션을 삭제하지 않습니다.
순서는 dock의 `DockOrderStore`와 공유하며 상태 갱신으로 다시 정렬하지 않습니다.
이름 변경·보관은 bridge의 native 제공자 동작을 사용하고 작업 중인 세션의 보관은 거부합니다.
터미널 연결은 기존 native launcher에서 명령만 조회하며 daemon 시작·설정 변경·실행을 하지 않습니다.
새 세션의 폴더는 서버 기본 폴더 또는 발견한 프로젝트 폴더만 선택할 수 있습니다.
실행 흐름은 해당 폴더의 저장 기록 중 native 세션 ID가 명시적으로 일치하는 기록만 보여주며,
기록이 없을 때 작업 단계나 세션 간 연결을 생성하지 않습니다. 일반 세션은 개별 호출을 시간순으로 표시하고
파일 변경·명령·오류·에이전트별 필터와 검색을 제공합니다. 변경 파일과 선택한 호출의 근거는 시간순 목록 옆에
표시하며 각 영역의 스크롤과 선택을 갱신 사이에 유지합니다. 파일별 diff 또는 교체 전·후 요청만 색상으로
표시하고 기록되지 않은 패치·작업 의존성·적용 성공을 추정하지 않습니다.

대화 캐시는 최대 20개 identity이며 전체 transcript를 Waga 디스크에 복제하지 않습니다.
초안은 정확한 수신 세션별로 localStorage에 저장합니다. 기록 없는 출처·역할·토큰 수는 추정하지 않습니다.

### 명시적 로컬 워크플로 실행

`waga run workflow.json` 또는 웹에서 표시된 계획을 사용자가 명시적으로 실행하는 조작으로
실행기를 시작합니다. 작업·검사 argv와 입출력을 읽고 작업마다 별도 git worktree에서
공식 Claude print 또는 Codex exec 경계로 실행합니다. 기본은 순차, 독립 파일 작업만 최대 두 개입니다.
기존 peer 메시지·imported trace·웹 명세 등록 자체는 실행 권한이 아닙니다. Claude Workflow
스크립트의 파일·프로세스 접근 제한 때문에 로컬 코디네이터가 결정적 검사와 자원 감시를 맡습니다.
모델 역할 기본값은 plan=opus, scan=haiku, edit/verify=sonnet이며 전역 설정은 변경하지 않습니다.

작업의 통과 조건은 작업자 성공, 검사 종료 코드 0, 별도 native 세션의 독립 검증 pass,
검증 중 산출물 불변입니다. 검증한 SHA-256과 같은 선행 산출물만 전달합니다. 통과한 작업은
재실행하지 않으며 검사 결과에 두 차례 연속 진전이 없으면 재계획 상태로 멈춥니다.
전부 통과해도 최종 검토 대기이며 웹의 완료 기록은 배포·머지·원본 적용을 실행하지 않습니다.

일반 대화 조회는 작업을 자동 생성하거나 관계·인계 모델을 호출하지 않습니다.
웹으로 전달한 지시는 원문 메시지와 연결하되 메시지별 전달 기록을 목표 단위 계획과
구분합니다. 현재 진행·승인은 기존 세션 상태·native 도구 항목에서 표시합니다.
스킬 수행 에이전트는 `waga plan <provider:session-id> [plan.json]`으로 원문 ID·계획을
읽고 시작 시 계획을 등록하며 단계 전환·막힘·계획 변경 시 같은 계획을 갱신합니다.
선행 ID·중복·순환·현재 revision을 검사하며 계획 등록은 native 실행이나 모델 호출을
하지 않습니다. 단계 종료 보고는 검사 통과가 아닙니다. 웹은 실행 흐름에서 선언한 계획을
표시하고 재조회합니다. 새 Waga 세션에 이 연동 지침을 전달하며 기존 세션 설정이나
전역 스킬 파일을 변경하지 않습니다. 형식과 연동 범위는 [작업 계획](../work-plans.md)을 따릅니다.

기존에 저장된 LLM 정리와 명시적인 갱신 API는 호환으로 유지합니다.
모델 제안은 관측한 호출·검사 통과와 구분하며 원문에 없는 출처·순환 의존성·
유효하지 않은 산출물 전달은 거부합니다.
정리는 기존 세션에 입력하지 않으며, 자동 실행 허가가 아닙니다. 검사 argv는 확인한
프로젝트의 npm test/check/lint 또는 cargo test --jobs 1 중에서만 제안 실행에 사용합니다.
근거가 부족하면 관계만 표시합니다. 원래 세션이 작업 중이거나 계획 뒤 코드·대화가 바뀌면
별도 실행을 거부합니다. 인계는 자동 초안으로 제공하되 사용자 정정을 덮어쓰지 않습니다.

`RunStore`는 실행·회차·자원·native 세션·정규화 span을 비공개 파일에 보관합니다.
실행별 bearer는 해당 실행의 이벤트·trace에만 접근하며 웹 제어는 쿠키·정확한 Origin을 요구합니다.
완료·수정 진행 상황은 호출 span과 분리합니다. 명시된 입출력만 데이터 의존성이고 native 호출
부모는 호출 관계입니다. 기존 Codex 세션은 목록·질의 경로를 유지하며 자동 실행·실시간 span
생성을 제공한다고 주장하지 않습니다. 운용·복구 한계는 [실행 문서](../web-executions.md)에 둡니다.

표준 Node 검증은 테스트 파일을 하나씩 실행하여 대량 병렬 worker 생성을 막습니다.

### CLI 요청 기록

CLI는 요청 ID·대상·전달 상태·native turn/message ID 및 회수한 답변 한 건을 개인 상태
디렉터리에 기록합니다. 2026-10-29부터 CLI 미전송 본문도 접수 전에 fsync하여 보관합니다.
디렉터리 0700·파일 0600과 소유권·symlink 검사를 적용하고, 본문은 UTF-8 64,000바이트,
미완료 요청은 128건·대기 대상 16개로 제한합니다. 전체 transcript와 provider daemon은 소유하지 않습니다.
`send`와 `ask --async`는 `local-queued`와 요청 ID를 바로 반환합니다. 상대의 native 접수·
대화 편입·실제 회신과 구분하며 `ask`의 동기 완료 계약은 유지합니다.
대상별 on-demand worker는 상속한 flock으로 단일 실행을 보장하고 송신 CLI 종료 후에도
발송·회신 회수를 이어갑니다. 같은 대상은 회신까지 직렬 처리합니다. 상시 daemon은 없습니다.
worker 장애 후에는 같은 대상의 새 메시지 또는 대기 요청의 `result`로 미전송분만 재개합니다.
새 호출이 없으면 자동 재시작하지 않습니다. 보관 실패는 접수 실패이며 worker 시작 실패는
보관된 요청 ID를 알립니다. 재접수 대신 원래 ID를 조회합니다. 전송 전 제한 시간은 접수부터
계산하고, 본문은 제출 직전 또는 최종 실패 시 제거합니다. 제출 미확정은 자동 재전송하지 않습니다.
인계에는 `ask --async`로 실제 수신 회신 한 건을 요청합니다. 단방향 알림은 무회신을 유지하며
원래 세션 답변 알림의 대기 ID·실패도 `result`에 노출합니다. 일반 알림은 새 릴레이를 만들지 않습니다.
`result`는 재전송 없이 원래 turn 또는 Claude의 명시적 요청 표식을 읽습니다.
원래 turn의 중단은 다른 turn을 따라갈 근거가 아니며 결과 미확정으로 남깁니다.
답변 수신 시 알림·호출 반환보다 먼저 답변을 원자적으로 고정하여 중단이나 재조회가
답변을 숨기거나 다른 답변으로 바꾸지 않습니다. 일반 출력과 JSON은 같은 완료 조건을
사용합니다. 오래된 Claude `reply-received` 기록의 답변도 현재 세션 상태와 무관하게
회수합니다. Codex의 진행 문장은 답변으로 고정하지 않습니다.
Codex가 제출 직후 같은 turn을 일시적으로 `interrupted`로 표시해도 답변 제한 시간까지
그 turn만 재조회합니다. 정상 완료로 바뀌면 최종 답변을 회수하고, 중단이 지속되면 실패로
반환합니다. 재전송이나 다른 turn의 답변 회수는 하지 않습니다.

Claude adapter의 단방향 `send`는 짧은 native 접수 확인 이후 반환합니다. CLI는 그보다 먼저
로컬 보관 결과를 반환합니다. `result`는 정확한 세션·
요청 ID의 native 큐 접수를 `receipt=queued`, 원래 message ID의 `queued_command` 대화
첨부를 `receipt=consumed`로 회수·저장합니다. 큐 제거만으로 대화 편입을 추정하지 않으며,
접수·대화 편입은 이해·작업 완료·승인을 뜻하지 않습니다. 별도 ACK 요청이나 릴레이는 없습니다.
정확한 원래 UUID의 구조화된 `continued-in` 기록은 세션 전환 증거로만 사용합니다.
미편입 요청의 `result`는 `result-unknown`·`continuedTo`·처리 미확인 경고로 표시하며,
접수 증거와 전환 정보는 저장합니다. 로그가 없어져도 확인한 전환 정보를 지우지 않습니다.
답변 대기 중 전환을 확인한 `ask`는 `CLAUDE_SESSION_CONTINUED`로 알립니다.
확인한 원래 답변·메시지 편입이 우선하고, 새 세션 로그 조회·큐 복사·자동 재전송은 없습니다.
Claude `send`도 로컬 peer 대기열을 나온 뒤 정확한 UUID·현재 socket·상태를 다시 확인합니다.

### 질의 완료 계약

`ask`의 완료 단위는 한 요청입니다. Claude는 정확한 대상·요청 표식의 peer 답변,
Codex는 제출 시 확보한 `turnId`의 완료 답변을 사용합니다. 접수 확인은 답변이 아니며,
답변 후 상대가 다른 작업을 계속하거나 승인·입력을 기다리는 상태는 회수를 지연시키지
않습니다. 작업 완료를 묻는 요청에는 peer가 그 작업 결과를 답해야 합니다. Waga가 세션
전체의 idle로 그 의미를 추정하지 않습니다.

```mermaid
flowchart LR
  A[요청 ID 생성] --> B[전달 또는 전달 전 대기]
  B --> C[요청에 연결된 답변 대기]
  C --> D[답변을 원자적으로 저장]
  D --> E[선택적 원래 세션 알림]
  E --> F[답변 반환]
  C --> G[timeout 또는 호출 중단]
  G --> H[result로 같은 요청 회수]
  H --> D
```

timeout·중단은 원격 실행 취소나 미전송을 뜻하지 않습니다. 요청 ID·전달 상태를 보존하고
재전송 없이 `result`로 확인합니다. 저장된 답변은 peer 상태 조회 없이 반환합니다.
전달 전 대기는 Codex의 공개 제출 경계 때문에 유지하지만, 전달 후 세션 idle 대기는
없습니다. 예전 `--until-idle` 호출과 Claude `reply-received` 기록에도 같은 계약을 적용합니다.

2026-09-10 설치된 Codex 0.154.0 `generate-ts --experimental` 스키마에서
`ThreadQueueAddParams`는 `threadId`, `input: UserInput[]`, `clientUserMessageId`만 받으며
`toolOutput`을 받지 않습니다. peer를 사용자 입력으로 승격하지 않기 위해 native queue
API를 사용하지 않습니다. 로컬 FIFO는 같은 상태 디렉터리의 Waga 프로세스끼리만 조정하며
외부 클라이언트의 동시 입력은 막지 못합니다. 접수 순서는 단일 append로 정하고,
PID와 시작 시각이 일치하는 살아 있는 호출만 대기열을 점유합니다.
본문 없는 과거 호출이 죽으면 기록만 남고 대신 제출하지 않습니다. 영속 접수된 CLI 요청은
worker가 발송을 맡으며 제출이 확인되거나 불확실해진 요청을 다시 제출하지 않습니다.

Claude 요청에는 `SendMessage` 도구와 호출자의 `uds:` 회신 주소를 명시합니다.
reply socket은 호출 동안만 유지됩니다. 호출 중에도 정확한 세션의 native JSONL에서
전송 직전 파일 크기 이후에 추가된 요청 표식의 답변을 읽어, 화면에만 답한 경우를 회수합니다.
소켓과 로그 중 먼저 받은 답변 한 건으로 완료하며, 대기가 끝나면 로그 조회도 중단합니다.
종료 후 복구는 해당 native JSONL의
assistant text 또는 원래 socket으로 보내는 SendMessage 본문에 있는 요청 표식에 한정합니다.
답변 표식은 모델이 생성하므로 누락 가능하며, 누락을 성공이나 다른 답변으로 대체하지 않습니다.
자세한 상태·종료 코드·시간 제한은 [README](../../README.ko.md#세션-간-메시지)를 따릅니다.

## Provider 경계

- Claude: `claude agents --json`의 background·interactive 항목을 모두 발견합니다.
  CLI는 전체 UUID를 identity로 사용하며 peer socket이 없어도 목록에서 숨기지 않습니다.
  native 목록 등록 전의 시작 승인 화면은 Waga retained marker와 실제 자식 PID에서 발견해
  입력 대기로 표시합니다. native 행이 나타나면 해당 상태·이름·peer socket 정보를 우선합니다.
  messaging은 현재 PID·UUID와 연결된 native peer Unix socket이 있을 때만 허용합니다.
  새 세션 기본값은 tmux의 분리된 retained 터미널에서 일반 `claude --session-id <uuid>`를
  실행하는 대화형 CLI입니다. 실행 설정의 BG 선택은 기존 `claude --bg`, `claude attach`,
  `claude rm` 경로를 유지합니다. 외부 CLI는 발견·기록 조회만 하며 원래 터미널의 화면을
  탈취하거나 resume으로 복제하지 않습니다. Desktop 전체 발견은 보장하지 않습니다.
  tmux가 없으면 대화형 생성은 실패하고, BG로 자동 전환하지 않습니다.
- Claude 생성 시 실행별 `--settings`에 제목 훅을 추가합니다. 시작 훅은 기능을 등록하고,
  `UserPromptSubmit`은 UUID별 이름 변경 요청을 한 번 전달합니다. 전달 전에는 대기 이름,
  전달 후에는 native 목록 이름을 표시합니다. 전달은 적용 확인이 아니므로 실패 시 F2로
  재요청합니다. 훅 없는 세션은 로컬 별칭입니다. 전역 설정·로그 수정이나 추가 모델 호출·폴링은 없습니다.
- Codex: 기존 native App Server daemon의 Agents 소유 최상위 세션만 사용하며,
  세션 생성·resume·archive와 메시지 전달도 그 daemon에 위임합니다. 일반 CLI나
  VSCode 대화 기록은 dock에 섞지 않습니다.
- Codex 화면은 `--remote`로 owning daemon의 원래 스레드에 붙습니다. remote CLI argv의
  권한 플래그는 0.155.1에서 `Permission overrides are not supported when resuming a remote task.`로
  거부됐습니다(2026-09-22 실측). 0.156.0 생성 App Server 스키마에는
  `thread/settings/update`의 `approvalPolicy`·`sandboxPolicy`와 `thread/resume`의 유효
  `approvalPolicy`·`sandbox`가 있습니다(2026-09-23 실측). F4는 이 공식 경계로 권한을
  새 TUI의 resume 이후 적용·검증하고, RPC 미지원·값 불일치·스레드 누락이면 화면 전환 전에 오류를 표시합니다.
  `null` 설정은 기존 YOLO를 되돌리지 않았으므로 기본 모드도 명시적인 설정 변경입니다.
  프로세스 시작 cwd는 선택한 세션 폴더로 지정하되 Codex `-C/--cd`는 넘기지 않습니다.
  0.167.0에서 이 옵션은 네이티브 Agents가 아직 로드하지 않은 다른 세션을 재개할 때도
  최초 폴더를 강제했습니다(2026-11-09 폐기용 실제 tmux·App Server·TUI 검증).
  세션 ID가 바뀌어도 cwd는 잘못 바뀔 수 있으므로 회귀 검사는 저장된 세션의 cwd와
  전환 후 실제 `pwd` 명령의 cwd·출력을 함께 확인합니다. 별도 Codex Agents View도 같은 원칙입니다.
- Dock 목록은 provider별로 독립 갱신합니다. 한쪽 조회가 대기 중이어도 다른 쪽은 계속
  갱신하며, 같은 provider의 조회는 중복 실행하지 않습니다. 미조회·오류 provider의 기존
  세션과 경고는 유지하고, 해당 provider의 성공한 조회에서 두 번 누락된 세션만 제거합니다.
  불완전한 Codex 목록을 삭제로 취급하지 않습니다.
- 사용량은 Claude OAuth usage endpoint·Codex App Server에서 읽어 5분 캐시합니다.
  Codex 사용량은 별도 연결에서 조회하며 목록 응답을 지연시키지 않습니다. 조회 실패는 세션 발견에 영향을 주지 않습니다.
- RPC 제출 확인 timeout은 전달 여부 불명으로 취급하며 자동 재전송·원격 작업 중단을 하지 않습니다.
- 새 세션 생성 전에 외부 라우터가 실패하면 provider 기본값으로 한 번만 계속하며,
  라우터가 이슈 본문·라벨·코멘트를 읽더라도 그 내용은 라우팅 근거로만 취급합니다.
  호출 인자와 v1 JSON 응답은 [local-llm-router 입출력 계약](2026-09-09-local-router-contract.md)을 따릅니다.

## Dock backend

Dock은 세션 목록과 관리를 담당합니다. 대화·도구·승인·모델 실행과 native 화면은
provider가 소유합니다. 사용법과 단축키는 [README](../../README.ko.md)에 둡니다.
새 세션 provider 실행 설정은 `$XDG_CONFIG_HOME/wattari-gattari/settings.json` version
2에 저장하고, version 1 Codex 전환 값은 읽을 때 변환합니다. 파일이 없거나 읽히지
않으면 provider 기본값으로 닫힙니다. Waga는 provider 승인 UI를 대신 소유하지 않고,
저장한 선택을 생성 시 provider 공개 인자로 전달할 뿐입니다.

- 생성 직후에는 해당 provider에서 새 native ID의 실제 정보를 확인해 먼저 표시하고 입력을 해제합니다.
  전체 목록은 백그라운드에서 갱신하며, 생성 확인 후 메타데이터 조회 실패는 생성 실패로 취급하거나 재전송하지 않습니다.
- 보관은 native 성공 확인 후 즉시 행을 제거하고 입력을 해제합니다. 창 정리·전체 목록 갱신은
  뒤에서 진행하며, 늦은 목록이 보관된 행을 복원하거나 종료된 dock을 다시 그리지 않습니다.

- 오른쪽 미리보기는 선택한 세션의 마지막 입력·응답을 읽기 전용으로 표시합니다.
  Codex는 `thread/items/list`를 최대 3페이지·페이지당 50항목, Claude는 해당 UUID의
  JSONL을 256KiB씩 뒤로 읽어 마지막 입력·응답을 찾고, 이후에는 추가된 부분만 읽습니다.
  도구 출력·사고 내용과 4MiB 초과 레코드는 제외하며 조회 범위 제한을 표시합니다.
  선택 debounce 150ms, 메모리 캐시 5초·최대 20세션, 입력·응답 각각 4,000자로 제한합니다.
  숨긴 dock·좁은 화면에서는 조회하지 않으며 별도 transcript 저장·모델 호출·daemon 기동은 없습니다.
  경로 변경은 즉시 재조회하고, 일시적 실패는 원인과 마지막 성공 시각을 표시하며 기존 내용을 유지합니다.
  넓은 화면의 응답 영역은 `PgUp`·`PgDn`으로 선택 세션을 유지한 채 페이지 스크롤하며,
  세션을 변경하면 처음 위치로 돌아가고 같은 세션의 자동 갱신에서는 현재 위치를 유지합니다.

- 새 세션 프롬프트는 여러 줄을 보존하고 Shift+Enter/입력 LF/Ctrl+J로 개행,
  Enter로 생성합니다. ↑↓·Home·End는 논리 줄 기준으로 이동하며 최대 5줄을 표시합니다.
  입력 중 Alt+P로 폴더 탐색창을 열고, 선택한 기존 폴더를 생성 요청의 cwd에 전달합니다.
  탐색창의 e 키는 직접 경로 입력으로 전환합니다.
  생성 중 중앙 모달은 bridge의 모델 선택·provider 생성 요청·접수 후 목록 조회 이벤트와
  경과 시간을 표시합니다. LLR 진행 이벤트를 지원하면 이슈 조회·판정 대기를 표시하고,
  최종 모델·추론 강도·등급·확신도·판정 사유·경고를 줄바꿈하여 표시합니다.
  판정 사유를 규칙 사유보다 먼저 보여주며, 작은 화면은 상세 일부를 생략합니다.
  임의 진행률은 사용하지 않으며 실패 시 원문 편집기로 복귀합니다.
- `auto`는 tmux가 있으면 `tmux`, 없으면 `direct`를 선택합니다.
- `tmux` 진입마다 별도 `waga-view-<uuid>` session과 overview 프로세스를 생성합니다.
  목록 선택·미리보기·현재 window는 터미널별로 독립적입니다. tmux 밖에서는 격리 server를,
  tmux 안에서는 현재 server를 사용해 중첩 tmux를 피합니다. 기존 공통 dock은 재시작하지 않습니다.
- 네이티브 TUI는 제공자 포함 세션 ID의 SHA-256으로 이름 붙인 `waga-retained-<hash>`
  session에 하나씩 보관하고 `link-window`로 각 화면에 연결합니다. 같은 server 내 동시 생성은
  tmux의 session 이름 유일성으로 중복 실행을 막습니다. 초기화 중인 창은 재접속하지 않습니다.
  다른 server 사이에는 창을 공유하지 않습니다.
- 창 선택과 Agents View 호출은 호출한 화면의 session을 명시합니다. 단순 session group은
  overview 프로세스까지 공유하므로 사용하지 않습니다. 한 터미널의 종료·연결 해제는 해당
  overview와 링크만 정리하며, 보관된 TUI는 다음 진입에서도 재사용합니다.
- 보관 창의 Codex frontend는 실제 client가 해당 window를 보고 있을 때 시작합니다.
  host가 `window_active_clients`를 확인하며, dock은 화면 안정화 대기보다 먼저 창을 연결·선택합니다.
  시작 시 터미널 배경색 조회가 숨겨진 창에서 실패한 채 캐시되는 경로를 피합니다.
  30초 동안 표시되지 않거나 조회가 실패하면 Codex를 시작하지 않고 오류를 남깁니다.
  이미 실행 중인 frontend의 색상 캐시는 바꾸지 않습니다.
- 같은 에이전트 창을 동시에 보면 화면·입력·TUI 스크롤은 공유됩니다. 창 크기는 현재 그 창을
  보고 있는 client 중 작은 화면을 따릅니다. 다른 terminal에 표시 중인 창은 자동 재접속하지 않고, 강제 재접속은
  `TMUX_VIEW_IN_USE`로 거부합니다. 다른 화면을 dock으로 돌린 뒤 재접속할 수 있습니다.
- RGB 전달을 설정한 Waga 격리 tmux server에서는 Claude 세션·Agents View 실행에만
  `CLAUDE_CODE_TMUX_TRUECOLOR=1`을 전달해 Claude의 기본 256색 제한을 해제합니다.
  기존 사용자 tmux server와 Codex 실행 환경에는 추가하지 않습니다.
- Claude 창은 선택 시 Linux `/proc`의 frontend 명령이 요청한 `attach`와 일치하는지 확인합니다.
  native Agents View로 이동했거나 식별할 수 없으면 해당 창만 재접속합니다. 주기적 감시는 없습니다.
  이 교체 규칙은 BG attach에만 적용합니다. 대화형 CLI는 Waga marker·전체 UUID·실제 자식
  PID를 확인한 원래 프로세스만 연결합니다. F4도 같은 프로세스를 유지하며, 종료·대상 불일치 시
  재실행하지 않습니다. 발견 목록에서 일시 누락되어도 대화형 창을 정리하지 않습니다.
- 대화 복구·CLI 교체는 명시적 단축키로 분리합니다. F3는 세션의 제공자 또는 제공자 필터를 따릅니다.
  Codex는 선택한 PC의 App Server에 연결하는 native `codex resume` 선택 화면을 엽니다.
  Claude는 native `--resume` 선택 화면과 실행별 훅을 사용해 전체 UUID·실제 cwd를 retained 창에 연결합니다. 선택 전에는
  세션 목록에 올리지 않고, 실행 중인 UUID를 고르면 새 picker frontend만 종료합니다.
  F5는 Waga 관리 marker·원래 PID·native idle 상태·활성 client 부재를 확인한 뒤,
  같은 UUID·cwd·이름·실행 옵션으로 설치된 CLI를 재실행합니다. 최초 프롬프트는 재전송하지
  않습니다. UUID별 실행 잠금으로 동시 교체를 막고, 원래 프로세스 종료와 새 native 등록을
  확인합니다. provider 설치·업데이트와 외부 CLI 교체는 하지 않습니다. 원격 요청은 기능 지원을
  확인한 owning PC에 전달하며, Dock 재로드 시 소비한 복구·재시작 요청을 지웁니다.
- Codex 창은 실행별 `tui.terminal_title=["thread-id"]`와 선택 시 화면 상단 두 줄로 식별합니다.
  0.153.2의 UUID 29자+`...` 제목은 알려진 목록과 접두사 충돌 시 확인 불가로 취급합니다. 제목은 재사용
  힌트일 뿐 메시지 대상은 항상 전체 ID입니다. 전역 설정과 transcript는 수정하지 않습니다.
  화면은 같은 세션·다른 세션·확인 불가로 구분합니다. 조회가 성공하고 `Agent command center`나
  다른 세션 ID가 확인된 경우 재접속합니다. 제목 미확정·조회 실패·빈 응답에서는 살아 있는
  화면을 유지해 진행 중인 복원을 끊지 않습니다. 필요하면 F4로 명시적으로 재접속합니다.
- 종료된 BG·Codex 창과 강제 재접속은 선택한 세션의 `attach`/`resume`으로 frontend를 교체합니다.
- 격리 tmux server의 `Alt+A`는 세션 window와 분리된 provider Agents View를 열고,
  `Alt+G`는 Dock으로 돌아갑니다.
- Waga session에만 mouse mode를 적용합니다. provider가 휠을 처리하면 전달하고,
  아니면 tmux scrollback을 사용합니다.
- `direct`는 현재 terminal을 네이티브 TUI에 넘긴 뒤 detach 또는 종료 시 dock을
  복원합니다. window 재사용, 공통 복귀 키와 화면 공유는 제공하지 않습니다.
  Codex는 PTY와 xterm의 Node 구현으로 실제 스레드 제목·입력 화면을 확인하고,
  tmux와 같은 접속 후 정책 적용·검증을 마친 뒤 사용자 입력을 전달합니다.
  준비 중에도 실제 terminal의 커서·색상·기능 응답은 전달합니다. 접속·정책 확인 실패는
  해당 frontend를 닫고 dock에 오류를 표시하며 owning daemon이나 스레드를 중단하지 않습니다.

tmux는 화면 배치와 전환만 소유합니다. provider daemon, 세션, transcript와 작업은
Waga dock 또는 tmux window의 수명과 독립적입니다.
대화형 Claude는 retained tmux pane 자체에서 실행하므로 그 pane을 종료하면 CLI도 종료됩니다.
Alt+X 두 번은 retained 소유권·원래 PID·UUID를 확인한 Waga 생성 CLI만 종료하고 그 창을 닫으며
transcript와 다른 세션은 보존합니다. 새 CLI의 `/exit`로 끝난 pane도 `remain-on-exit off`로 창이 닫힙니다.
단순 client·WezTerm·dock 종료는 retained pane을 유지합니다. Claude 자체의 사용량 한도 대기는
프로세스 안에 남으며 Waga는 대기 타이머나 자동 재시작 정책을 소유하지 않습니다.
전원 종료·재부팅·로그아웃 복구는 다루지 않습니다.

진단 이벤트는 세션 ID·loaded 목록 변화·tmux 창 조작·화면 식별 결과와 조회 종료 코드·native TUI 종료 결과만 기록하며
프롬프트와 transcript는 제외합니다. 30일 보관용 logrotate·timer 설정은 [integrations](../../integrations/)에 둡니다.

## 변경 검증

명시적으로 등록한 실행 계획은 `waga plan ... --execute`로 기존 격리 실행기에 인계합니다.
원래 사용자 지시·담당 세션·계획 revision에 연결하고 같은 revision은 중복 실행하지 않습니다.
조건 분기는 검증된 JSON 산출물의 필드·해시로 결정하고, 선택되지 않은 경로는 모델 호출 없이
제외합니다. 선택 경로 합류·검사 실패 수정·자원 및 시도 한도는 코드가 관리합니다.
등록·실행 계약과 예시는 [계획 연결 문서](../work-plans.md)를 따릅니다.

`관측 → 최소 재현 → 가설 → 계측 → 수정 → 회귀 테스트`로 진행합니다.
파서·어댑터는 실제 출력 fixture로, 실제 provider는 이름·작업 디렉터리가 `waga-proof-*`인
폐기용 세션으로만 검증합니다. 명령과 결과 해석은 [테스트 절차](../testing-plan.md)를 따릅니다.
최종 tree에서 예상 밖 staged·untracked 파일과 완료된 TODO를 정리하고 미검증 런타임을 명시합니다.

`git push`, npm 배포, 사용자 전역 설정 변경과 기존 세션 조작은 별도 사용자 요청이
있을 때만 수행합니다.
