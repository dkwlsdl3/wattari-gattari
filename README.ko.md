# Wattari Gattari

[![CI](https://github.com/dkwlsdl3/wattari-gattari/actions/workflows/ci.yml/badge.svg)](https://github.com/dkwlsdl3/wattari-gattari/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[English](README.md) · [아키텍처](docs/adr/README.md) · [라이선스](LICENSE)

Wattari Gattari(`waga`)는 Claude Code와 Codex의 활성 세션을 한 dock에서 열고
연결하는 로컬 CLI와 웹 작업실입니다. 실제 세션 실행과 승인 화면은 provider가 소유합니다.

![Waga session dock 데모](docs/assets/wattari-gattari-demo.gif)

## 핵심 기능

- 프로젝트별 세션 탐색과 네이티브 TUI 연결
- 검색·필터·수동 정렬·이름 변경·생성·보관
- Claude·Codex 사용 한도 표시 (5분 캐시)
- 넓은 화면에서 선택한 세션의 마지막 입력·응답 미리보기
- `waga send` 단방향 알림과 `waga ask` 응답 요청
- Global Dock의 PC 선택, SSH로 원격 Dock 접속과 PC 간 메시지 전달

## 여러 PC 연결

`waga`를 실행하면 모든 PC의 세션을 보여주는 통합 Dock이 열립니다.
`Tab`은 전체 PC → 현재 PC → 원격 PC → 전체 PC, `Shift+Tab`은 전체 제공자 → Codex → Claude → 전체 제공자로
독립적으로 순환합니다. 세션에서 Enter를 누르면 해당 PC의 네이티브 TUI로 바로 연결하고,
`Alt+G`로 원래 통합 Dock에 돌아옵니다. 입력창·설정창과 네이티브 TUI의 Tab 동작은 유지합니다.
PC별 순서는 등록 순서를 유지합니다. 기본 목록과 PC 탭에는 연결된 PC만 표시하며,
세션이 없는 폴더는 숨깁니다. **Alt+P**로 PC 연결 설정을 열면 미연결 PC와 마지막 조회 자료·오류도 확인할 수 있습니다.
연결된 PC에서 Enter를 누르면 통합 Dock의 해당 PC 탭으로 이동하며, 이후 Tab도 PC 탭을 순환합니다.
원격 PC 제목이나 프로젝트에서 **Alt+D**는 provider 기본값, **Alt+N**은 라우팅을 사용하는
해당 PC의 새 세션 프롬프트 입력창을 바로 엽니다. PC 제목에서는 상대 PC의 기본 폴더를,
프로젝트·세션에서는 그 작업 폴더를 사용합니다. 원격 입력창의 Esc는 통합 Dock으로 돌아옵니다.
이름 변경·보관·순서 변경은 해당 PC의 관리 Dock에서 합니다. 같은 PC 탭 표시를 사용하며,
편집 중이 아닐 때 Tab은 통합 Dock으로 복귀하고 Shift+Tab은 제공자를 전환합니다.

통합 Dock이 보일 때 Tailscale의 PC를 자동으로 찾되 새 PC에 자동 접속하지 않습니다.
Alt+P에서 PC를 선택하고 계정명을 한 번 입력해 연결합니다. 확인된 접속 정보는 저장하며,
등록 후에는 해당 PC 탭으로 돌아오며, 이후에는 저장한 정보로 접속 상태를 확인합니다.
원격 PC에는 Waga와 tmux가 필요합니다.
Tailscale SSH가 켜진 PC는 공식 `tailscale ssh`의 호스트 키 확인을 사용하며, 그 외에는 기존
SSH 인증과 호스트 키 검증을 따릅니다. SSH 서버 설정이나 키를 자동 변경하지는 않습니다.
Tailscale이 없는 환경은 [설정 예시](integrations/hosts.example.json)로 수동 등록할 수 있습니다.

```sh
waga --hosts /absolute/path/hosts.json
waga list --host home-wsl --hosts /absolute/path/hosts.json --json
waga ask codex:<전체-ID> '인계문을 확인하고 한 번 회신해 주세요' --async --host home-wsl --hosts /absolute/path/hosts.json
waga result <요청-ID> --host home-wsl --hosts /absolute/path/hosts.json --json
```

기본 등록 파일은 `~/.config/wattari-gattari/hosts.json`이며 XDG_CONFIG_HOME을 따릅니다.
검증한 연결만 이 파일에 저장하며, 꺼진 PC와 연결 설정이 필요한 PC는 Alt+P에서 구분합니다.
휴대전화는 제외하고, 기존 등록의 이름·ID·순서는 유지합니다. CLI의 `--host`에는 목록에 표시된 등록 ID를 씁니다.
`local-queued`는 상대 PC Waga의 접수이며 실제 수신·답변은 결과에서 확인합니다.
연결 실패 후 메시지를 자동 재전송하지 않습니다. 이번 연결은 PC 간 직접 SSH이며
Oracle의 상시 접수·중계는 포함하지 않습니다. [설계와 연결 계약](docs/adr/2026-11-03-global-dock.md).

Alt+P에서 `u`는 선택한 원격 PC만 업데이트합니다. 현재 PC에서 `u`를 누르거나 어느 행에서든
`U`를 누르면 로컬과 등록 PC 전체를 함께 업데이트합니다. CLI도 기본값은 로컬과 등록 PC 전체입니다.

```sh
waga update --source /absolute/path/wattari-gattari
waga update --host home-wsl
```

`--source`로 지정한 깨끗한 checkout의 현재 커밋을 먼저 로컬에 설치하고 같은 소스 묶음을 등록 PC에 배포합니다.
생략하면 프로젝트 GitHub의 최신 `main`을 내려받습니다. `--all`도 전체 갱신으로 사용할 수 있습니다.
시작 PC에 Git과 네트워크 연결이 필요하며 조회 실패 시 설치본을 변경하지 않습니다.
설치기는 현재 버전의 후속 커밋인지 이력으로 확인하고 구버전·다른 이력·이력 누락을 거부합니다.
원격 실패는 PC별로 보고하며 로컬 갱신을 취소하거나 다른 PC의 배포를 막지 않습니다.
주기적으로 배포하지는 않습니다. 꺼진 PC의 실패는 같은 명령으로 재시도합니다.
원격의 Node가 SSH PATH에 없으면 등록 항목에 `node` 실행파일의 절대 경로를 지정하십시오.
설치 성공 후 고정 실행 경로를 등록 파일에 저장합니다. 기존 Claude·Codex와 메시지 worker는
유지하고 Dock 화면만 복귀 후 자동 적용합니다. 설치/기동 실패 시 이전 버전을 유지합니다.
이 기능이 없던 예전 설치본은 첫 업데이트 뒤 원격 Dock을 한 번 다시 열어야 합니다.
설치 시 `~/.local/bin/waga`도 연결합니다. npm link로 등록한 `waga`도 관리 설치본이 있으면
그 버전을 실행합니다. 개발 코드는 명시적으로 `node src/cli.mjs`로 실행합니다.

## 요구 사항과 설치

- Linux, Node.js 22 이상, 로컬 저장의 동시 갱신에 사용하는 `flock`(util-linux)
- Agents 기능을 지원하는 Codex CLI와 Claude Code
- 선택 사항: 화면 재사용과 공유를 위한 tmux

새 Claude를 기본 대화형 방식으로 실행하려면 tmux가 필요합니다.
tmux 없이 생성하려면 `Alt+S`에서 Claude 실행 방식을 BG로 선택합니다.

provider 업데이트 뒤에는 `waga doctor`로 연결 환경을 확인하십시오.

```bash
git clone git@github.com:dkwlsdl3/wattari-gattari.git
cd wattari-gattari
npm install
npm link
waga doctor
```

이 프로젝트는 npm에 배포하지 않습니다.

## 빠른 시작

```bash
waga                            # 모든 프로젝트의 통합 dock
waga --cwd ~/work/my-app        # 한 프로젝트로 제한
waga --backend direct           # tmux 없이 실행
waga --backend tmux             # tmux backend 필수
waga list --provider claude
waga list --json
waga serve                      # 로컬 브라우저 작업실

waga send codex:<thread-id> "ADR을 확인해 주세요"
waga ask claude:<session-id> "현재 API 계약을 검토해 주세요"
waga ask codex:<thread-id> "전체 검증을 수행해 주세요"
waga open codex --cwd ~/work/my-app
```

`waga agents`는 `waga list`의 별칭입니다. 대상은 `claude:<id>` 또는
`codex:<id>`처럼 provider 접두사가 붙은 ID를 권장합니다.

### 웹 작업실

`waga serve [--port 4317] [--cwd PATH]`를 실행하고 출력된 접속 링크를 여십시오.
서버는 `127.0.0.1`에만 바인딩하며, 링크의 비밀값으로 인증한 뒤 HttpOnly 쿠키를 사용합니다.
비밀값은 주소창에서 제거됩니다. 서버 재시작 후에는 새 접속 링크가 필요합니다.

**실행 흐름**은 dock에 보이는 Claude·Codex 세션 기록을 자동 수집합니다.
Claude 로컬 JSONL과 Codex 공식 App Server의 도구 호출·결과를 읽으며, 식별자가 남은
하위 에이전트도 연결합니다. 파일 가져오기나 제공자 설정 변경이 필요하지 않습니다.
`waga run` 실행에는 작업 의존성·검사·독립 검증·재시도 결과도 표시합니다.
호출 종료만으로 통과시키지 않습니다. [수집 범위와 제한](docs/web-executions.md)을 참고하십시오.
실행 방법과 제한은 [로컬 워크플로 실행](docs/web-executions.md#로컬-워크플로-실행)을 참고하십시오.
기본 **세션 대화**에서 실제 세션을 한 번 선택하고 입력합니다. 웹 입력은 항상 사용자 지시입니다.
상단의 작업 묶음 선택·수동 5단계 등록·담당 세션 연결은 화면에서 제거했습니다.
Claude·Codex 모두 대화 하단의 한 입력창으로 지시하며 작업 중에도 추가 메시지를 보낼 수 있습니다.
권한 질문은 같은 화면에 실제 선택지 버튼으로 표시합니다. 인식하지 못한 질문은 원본 입력을
같은 화면에서 제공합니다. 세션 간 메시지만 peer로 구분합니다.

대화는 native 기록을 시간순으로 표시합니다. 위로 스크롤하면 이전 페이지를 불러오고 읽던 위치를
유지합니다. 이전 대화 불러오기 버튼도 제공합니다. 최근 응답 두 건으로 대체하거나 4,000자로
자르지 않습니다. Codex는 공식 items cursor를, Claude는 읽기 전용 JSONL 위치를 사용합니다.
도구 출력·추론은 대화 본문에서 제외합니다. Claude의 손상·초대형 로그 항목을 건너뛰면 표시합니다.
대화는 서버에 복제하지 않으며 브라우저를 새로 열어도 native 원본에서 다시 읽습니다.

Enter로 전송하고 Shift+Enter로 줄바꿈합니다. 초안은 정확한 수신 세션별로 localStorage에
저장합니다. 숨긴 탭은 갱신하지 않습니다. 브라우저를 닫아도 native 작업은 계속됩니다.
네트워크 오류는 자동 재전송하지 않으며 **답변 다시 확인** 또는 "waga result <request-id>"로
회수합니다. 웹 작업 식별자는 같은 서버의 최근 100건 범위에서 중복을 막습니다.

상시 실행용 예시는 [사용자 서비스 템플릿](integrations/waga-web.service.example)에 있습니다.
설치 경로·Node 경로·작업 폴더를 실제 값으로 바꿔 수동 설치합니다. 웹 명령 자체는
사용자 서비스나 provider daemon을 설치·재시작하지 않습니다.
템플릿을 `~/.config/systemd/user/waga-web.service`로 저장한 뒤
`systemctl --user daemon-reload`와 `systemctl --user enable --now waga-web.service`로 등록합니다.
상태·로그는 `systemctl --user status waga-web.service`와
`journalctl --user -u waga-web.service`로 확인합니다.
서비스는 Codex/Claude와 독립적으로 실행되며 장애 시 자동 재시작합니다.
접속 키는 `${XDG_STATE_HOME:-~/.local/state}/wattari-gattari/web-token`에 저장되어
재시작 후에도 브라우저 인증이 유지됩니다. 새 브라우저에서는 파일의 키를
`http://127.0.0.1:4317/#<키>`로 열어 접속합니다. 서비스 로그에는 키를 남기지 않습니다.

### 새 세션 자동 모델 라우팅

`Alt+D`는 이 조회를 건너뛰고 provider 기본값으로 바로 생성합니다.

`Alt+N`으로 새 세션을 만들면 Waga가 별도 로컬 프로젝트인
`local-llm-router`를 생성·호출할 수 있습니다. Waga 코어에는 개인 모델 정책이나
GitLab 인증을 넣지 않으며, 라우터가 없거나 실패하면 provider 기본값으로 세션을
생성합니다.

라우터의 `router.config.json`에서 네 단계 모델 별칭과 기준을 정합니다. 기본 템플릿은
Codex가 `Sol low → Sol medium → Astra low → Astra xhigh`, Claude가
`Sonnet low → Opus low → Fable low → Fable high` 순서이며, 실제 정책의 정본은
standalone 라우터입니다. 이슈 번호가 있는 프롬프트를 라우터에 넘기면 라우터가
선택적으로 제목·본문·라벨·코멘트를 읽어 점수에 반영할 수 있습니다. 조회 결과는
라우팅 근거로만 쓰고 작업 지시나 자동 실행으로 전달하지 않습니다.

기본 경로는 `~/Projects/local-llm-router`이며 `WAGA_LOCAL_ROUTER_DIR`로 바꿀 수
있습니다. 경로가 비어 있으면 Waga가 기본 템플릿을 복사하고, 기존 파일이 있으면
덮어쓰지 않습니다.

입력창에는 생성 전 provider 기본 미리보기가 표시되고, 최종 라우팅 결과는 세션 생성
알림에 표시됩니다. 이미 열린 세션의 모델을 바꾸거나 Waga가 이슈 데이터를 직접
조회하지는 않습니다. subprocess 입력과 v1 응답 필드는
[라우터 계약 문서](docs/adr/2026-09-09-local-router-contract.md)에 정의되어 있습니다.

새 세션 입력은 Shift+Enter(또는 Ctrl+J)로 개행하고 Enter로 생성합니다.
여러 줄 붙여넣기를 보존하며 ↑↓로 줄 사이를 이동합니다. 생성 중에는 중앙 모달에
모델 선택·세션 생성 요청·목록 반영 단계와 경과 시간을 표시합니다.

입력 중 `Alt+P`로 폴더 탐색창을 엽니다. ↑↓로 폴더를 고르고 Enter로 들어가거나
현재 폴더를 선택합니다. Backspace로 상위 폴더에 가고 Esc로 취소합니다.
탐색창에서 `e`를 누르면 경로를 직접 입력할 수도 있습니다. 목록에 세션이 없는 폴더도
지정할 수 있으며, 폴더는 이미 존재해야 합니다. 직접 입력한 상대 경로는 현재 선택된
작업 폴더를 기준으로 해석합니다. `--cwd`로 목록을 제한한 Dock에서
다른 폴더에 생성한 세션은 해당 목록 필터에 표시되지 않습니다.

### 새 세션 실행 설정

Dock에서 `Alt+S`를 누르면 새 세션에 적용할 Claude·Codex 실행 설정 화면을 엽니다.
`Tab`으로 provider를 바꾸고, `↑`·`↓`로 항목을 고른 뒤 `Space`로 선택합니다.
라디오 그룹은 하나만 선택되고 체크박스 그룹은 여러 항목을 선택할 수 있습니다.
`Enter`는 저장, `Esc` 또는 `Alt+S`는 취소입니다.

- Claude: 대화형 CLI(기본) 또는 BG 실행 방식과 승인 권한(`default`, `manual`, `acceptEdits`, `auto`, `dontAsk`, `plan`,
  `bypassPermissions`)과 `dangerously-skip-permissions`, `restricted`, `bare`,
  `disable-slash-commands`, `strict-mcp-config` 실행 옵션을 설정합니다.
- Codex: 승인 정책(`default`, `untrusted`, `on-request`, `never`, `granular`),
  샌드박스(`default`, `read-only`, `workspace-write`, `danger-full-access`), 승인
  검토자, 응답 요약 수준, 세부 승인 항목과 provider 모델 대체 허용을 설정합니다.

Waga는 선택한 값을 새 세션 생성 시 Claude CLI의 실행별 플래그와 Codex App Server의
`thread/start`·첫 `turn/start` 파라미터로 전달합니다. provider의 native 승인 화면과
실행은 각 provider가 계속 소유합니다. `Alt+Y`는 Codex의 기본값과 YOLO
(`approvalPolicy=never` + `sandbox=danger-full-access`)를 빠르게 전환하는 호환
단축키입니다.

설정은 `$XDG_CONFIG_HOME/wattari-gattari/settings.json`(기본값
`~/.config/wattari-gattari/settings.json`)의 version 2 문서에 저장됩니다. 기존
version 1 Codex 전환 설정은 읽을 때 provider 설정으로 변환되며, 파일이 없거나
읽을 수 없으면 provider 기본값으로 닫힙니다. 기존 세션과 `send`·`ask`에는 영향을
주지 않고, 다음에 만드는 Claude·Codex 세션부터 적용됩니다.

## Dock 조작

120열 × 20행 이상이면 오른쪽에 최근 대화를 표시합니다. 선택 후 150ms를 기다려
해당 세션만 조회하고 5초 캐시하며, dock이 숨겨지면 조회하지 않습니다.
긴 기록은 일부만 표시하며 터미널 화면 복제는 아닙니다. 마지막 응답은 이전 입력의
응답일 수 있습니다. 오른쪽 응답이 길면 `PgUp`·`PgDn`으로 선택을 바꾸지 않고
응답 영역만 페이지 단위로 스크롤할 수 있습니다. 추가 모델 호출이나 별도 대화 로그
저장은 없습니다.

| 키 | 동작 |
|---|---|
| `↑` / `↓` | 이동 |
| `Shift+↑` / `Shift+↓` | 세션 표시 순서 변경 |
| `←` / `→` / `Enter` | 프로젝트 접기·펼치기 |
| 세션에서 `Enter` | 실행 중인 네이티브 TUI로 복귀 |
| 세션에서 `F4` | 네이티브 TUI 강제 재접속 |
| `/` | 세션 검색 |
| `Tab` / `Shift+Tab` | PC 순환 / 전체 → Codex → Claude 순환 |
| `Alt+V` | 트리 / 상태 보기 전환 (일반 Dock에서만, PC·제공자 필터 유지) |
| `F2` | 선택한 세션 이름 변경 |
| `F3` | 선택한 PC·폴더에서 Claude 또는 Codex의 과거 대화 선택 화면 열기 |
| `F5` | 선택한 Waga 관리 Claude CLI를 설치된 최신 실행 파일로 재시작 |
| `Alt+N` / `Alt+R` | 새 세션 / 새로고침 |
| `Alt+D` | local-llm-router를 거치지 않는 provider 기본값 새 세션 (편집 중 `Alt+D`로 전환) |
| `Alt+S` | 새 세션 Claude·Codex 실행 설정 |
| `Alt+Y` | 새 Codex 세션 실행 모드 기본값 / YOLO 전환 |
| `Alt+X` 두 번 | 세션 종료·보관 (대화 로그 보존) |
| `Alt+Q` | Waga 종료 |
| `PgUp` / `PgDn` | 오른쪽 선택 응답만 페이지 단위로 스크롤 |

기본 `auto`는 tmux가 있으면 세션 창을 재사용하고, 없으면 `direct`로 실행합니다.
여러 터미널에서 `waga`를 실행하면 각각 목록과 에이전트 화면을 독립적으로 선택합니다.
동일한 에이전트 창을 열면 그 창의 화면과 입력은 공유합니다. 한쪽 Waga를 닫아도
다른 화면과 보관된 에이전트 창은 유지됩니다. 변경은 새로 실행한 Waga부터 적용됩니다.
네이티브 화면에서 돌아오는 키는 다음과 같습니다.

- Waga 격리 tmux: `Alt+G`로 dock, `Alt+A`로 별도 provider Agents View
- 기존 tmux 안: prefix 뒤 `0`으로 dock
- direct: Claude BG는 `Ctrl+Z`, Claude CLI는 tmux prefix 뒤 `d`, Codex는 `Ctrl+D`로 native view 종료·분리

Waga 격리 tmux는 원격 화면에서 드래그한 텍스트를 로컬 터미널의 클립보드로 전달하고
하이퍼링크를 보존합니다. 터미널의 OSC 52 지원이 필요합니다. WezTerm에서는
`Shift+클릭`으로 로컬 브라우저에서 링크를 열 수 있습니다. 마우스 보고 중의
Ctrl+클릭을 별도로 설정했다면 그 조합도 사용할 수 있습니다.

Claude `←`나 Codex `/agents`로 내부 이동해도, dock에서 다시 선택하면 해당 세션으로
연결합니다. 창 재사용 판정은 [ADR](docs/adr/README.md)에 있습니다.
Codex 네이티브 Agents에서 다른 폴더의 기존 세션을 열면 그 세션에 저장된 작업 폴더를 사용합니다.

- **이름 변경:** Codex는 즉시, Waga에서 만든 훅 지원 Claude 세션은 다음 프롬프트 때
  한 번 반영합니다. 훅 없는 Claude 세션은 로컬 별칭이며 저장 안내로 구분합니다.
- **보관:** 대화 로그는 남깁니다. Codex는 archived sessions로 옮기고,
  Claude BG는 job과 관리 worktree를 정리합니다. Waga가 만든 Claude CLI는 종료하고
  연결된 창을 모두 닫습니다. 새 CLI는 `/exit`로 종료해도 창을 남기지 않습니다.

새 Claude는 tmux의 분리된 터미널에서 일반 `claude`로 실행합니다. tmux가 필요하며,
`Alt+S` → Claude 실행 방식 → BG를 고르면 기존 `claude --bg`도 계속 사용할 수 있습니다.
목록에는 CLI와 BG를 구분해 표시합니다. Waga가 만든 CLI는 재접속·F4에도 같은 프로세스를
유지하며, WezTerm이나 dock을 닫아도 tmux에서 계속 실행합니다. 이를 통해 구독과 설정이
지원하는 Claude 자체의 사용량 한도 대기를 유지합니다. Waga가 재시도 스케줄러를 추가하지는
않습니다. 자세한 조건은 [Claude 공식 문서](https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset)를 참고하세요.
외부 CLI도 발견하지만 화면은 원래 터미널에서 관리합니다. Desktop은
`claude agents --json`에 노출되는 세션만 대상입니다. 전원 종료·재부팅·로그아웃 복구는 범위 밖입니다.

`F3`는 선택한 세션의 제공자에 맞는 과거 대화 목록을 엽니다. 폴더 행이나 빈 Dock에서는
`Shift+Tab`으로 제공자를 고를 수 있고, 전체 필터에서는 Claude가 기본입니다.
Codex는 선택한 PC의 App Server에 연결하는 `codex resume`을 별도 창에서 엽니다.
Dock으로 돌아가려면 `Alt+G`를 누릅니다.
Claude의 `--resume`은 복구된 대화의 원래 ID와 작업 폴더로 연결하며 실행 중인 CLI 대화를
중복으로 열지 않습니다. Claude 목록은 `Esc`로 취소할 수 있습니다. `Ctrl+A`로 다른 프로젝트까지
검색하면 Claude 기본 동작에 따라 `cd … && claude --resume …` 명령을 복사하고 종료할 수 있습니다.
`F5`는 같은 ID·폴더·이름·실행 옵션을 유지하고 최초 프롬프트는 다시 보내지 않습니다.
작업·승인 대기 중이거나 다른 터미널에서 보고 있는 CLI는 재시작을 거부합니다.
CLI 업데이트 설치는 별도이며, `F5`는 해당 PC에 이미 설치된 실행 파일을 사용합니다.
원격 PC도 지원하지만 양쪽 Waga가 이 단축키를 지원하는 버전이어야 합니다.

Codex 0.153.4의 재접속 화면이 예전 출력으로 덮이면 `/raw on`으로 우회할 수 있습니다.
서식만 단순해지고 로그는 유지됩니다. 새 TUI에서는 다시 필요할 수 있으며,
Waga가 다른 세션의 표시 모드나 전역 설정을 바꾸지는 않습니다.

## 세션 간 메시지

- `send`: 단방향 알림을 영속 보관하고 `local-queued`를 바로 반환합니다.
  로컬 보관 확인이며 상대 접수·회신 확인이 아닙니다.
- `ask --async`: 요청을 보관하고 ID를 바로 반환합니다. 작업 인계에는 짧은 수신 회신
  한 건을 요청하고 `waga result <request-id> --json`으로 확인합니다.
- `ask`: Claude는 작업 중에도 native peer 큐에 넣고 요청 ID가 붙은 답변을 기다립니다.
  Codex는 Waga 호출끼리 접수 순서대로 기다린 뒤 대상이 idle이면 peer turn을 제출하고,
  그 turn이 완료되면 마지막 답변을 반환합니다. 두 provider 모두 요청에 연결된 답변을
  받으면 질의가 끝나며, 상대가 다른 작업을 계속하는지는 완료 조건이 아닙니다.
- `--until-idle`은 오래된 세션·스크립트와의 호환을 위해 허용합니다.
  별도의 세션 idle 대기를 추가하지 않으며 새 호출에는 생략합니다.
- `ask --notify-origin`: Claude Code 세션에서 실행한 `ask`가 답을 받으면 원래 세션에
  요청 ID와 답변을 native 메시지 한 건으로 알립니다. 백그라운드 호출과 `--until-idle`을
  함께 쓸 때도 답변 도착 시점에 알립니다.
  긴 답변은 앞부분만 보내고 전체 답변은 `waga result <request-id>`로 읽습니다.
  원래 세션의 메시지 소켓이 없는 환경에서는 이 옵션을 사용할 수 없습니다.

진행 출력에는 요청 UUID와 전송 상태가 함께 나옵니다.

| 상태 | 의미 |
|---|---|
| `queued` / `delivery=local-queued` | Waga가 본문을 보관함. native 전달은 아직 대기 중 |
| `not-sent`, `waiting-local`, `waiting` | 미전송. 각각 준비, Waga 대기열, 대상 busy 대기 |
| `submitting` | 제출 중. 연결 종료 시 전달 여부 불명 |
| `submitted` | 제출됨. Claude는 수신 확인 전, Codex는 native 제출 확인 |
| `accepted` | Claude가 접수를 확인함. 작업 완료는 아님 |
| `reply-received` | 요청에 연결된 답변 수신. 세션 idle 대기 없음 |
| `working` | 요청 turn의 완료 답변을 아직 기다리는 중 |
| `replied` | 요청에 연결된 답변 반환 |

장시간 검증에는 시간 제한을 명시합니다. Codex의 기본 전송 전 대기는 1800초,
제출 후 답변 대기는 180초입니다. Claude의 `--wait-timeout`은 전송 전 대상 확인에만
사용하며, 큐에서 기다리는 시간도 `--reply-timeout`에 포함됩니다.

```bash
waga ask codex:<thread-id> "현재 변경을 검증해 주세요" --wait-timeout 1800 --reply-timeout 1800
waga ask claude:<session-id> "결과를 알려 주세요" --notify-origin --reply-timeout 1800
waga result <request-id> --json
```

`result`는 재전송하거나 다른 turn을 따라가지 않습니다. Claude 답변이 저장된 오래된
`reply-received` 기록도 세션 접속 없이 반환하며, 일반 출력·JSON 모두 답변을 제공합니다.
호출 중단은 미전송을 뜻하지 않습니다. 출력된 요청 ID로 회수합니다. 답변을 회수하거나
단방향 `send`의 접수를 확인하면 종료 코드 0,
대기·미전송·결과 미확정·중단 상태면 3, 조회 자체가 실패하면 1입니다.
`ask`/`send` 오류는 종료 코드 1이며 요청 ID와 전달 상태를 출력합니다.
파이프로 출력할 때는 `set -o pipefail`을 사용해야 `tail` 등의 성공이 실패를 가리지 않습니다.

요청 메타데이터와 회수한 답변 한 건은 `$XDG_STATE_HOME/wattari-gattari/requests/`
(기본 `~/.local/state/wattari-gattari/requests/`)에 개인 권한으로 저장합니다.
CLI 미전송 요청의 본문은 접수 전에 디스크에 동기화하여 보관합니다(디렉터리 0700, 파일 0600).
대상별로 필요할 때 실행하는 독립 worker가 송신 CLI 종료 후에도 전달·회신 회수를 이어갑니다.
웹 서버 실행이나 provider daemon 재시작은 필요하지 않습니다. 같은 대상의 발송·답변 대기는
직렬 처리하며, 비동기 접수로 busy Codex turn에 끼워 넣지는 않습니다.
본문은 UTF-8 64,000바이트, 미완료 요청은 총 128건·대기 대상 16개로 제한합니다.
전송 전 제한 시간은 로컬 접수 시점부터 계산합니다(기본 1800초, 최대 24시간).
본문은 native 제출 또는 최종 실패 시 제거합니다. worker가 죽으면 같은 대상의 새 메시지나
대기 중 요청의 `result` 조회로 미전송 요청을 재개합니다. 새 호출이 없으면 자동 복구하지 않습니다.
worker 시작 실패 시에도 보관된 요청 ID를 반환하므로 새로 보내지 말고 그 ID로 조회합니다.
제출 여부가 불확실하거나 이미 제출된 요청, 본문이 없는 과거 요청은 자동 재전송하지 않습니다.
전체 대화는 복사하지 않으며 최초 회수 답변은 고정됩니다. `result --json`의 `notification`은
원래 세션 알림의 대기 요청 ID 또는 실패를 보여 줍니다. 알림의 실제 전달은 그 ID로 확인합니다.
대기열은 같은 상태 디렉터리를
쓰는 Waga 호출끼리만 순서를 정하며, provider UI나 다른 클라이언트 입력까지 예약하지 않습니다.
Claude 요청에는 `SendMessage`와 `uds:` 회신 주소를 명시합니다. 호출 중 화면에만 남긴 답변도
전송 이후 해당 세션의 native 로그에 추가된 `[WAGA REPLY <request-id>]` 표식으로 회수합니다.
늦은 답변도 같은 표식으로 찾으며, 소켓과 로그 중 먼저 받은 답변 한 건만 반환합니다.
Claude `send`의 접수 확인이 늦으면 `waga result <request-id>`로 native 로그를 다시 조회합니다.
`receipt=queued`는 큐 접수, `receipt=consumed`는 원래 메시지가 대화에 편입됐다는 뜻입니다.
확인 결과는 저장되며, 메시지 이해·작업 완료·승인을 보장하지 않습니다.
Claude의 원래 로그에 세션 전환이 기록됐지만 메시지 편입을 확인하지 못하면 `result`는
큐 접수 증거를 유지하면서 `result-unknown`·`continuedTo`·처리 미확인 경고를 반환합니다(종료 코드 3).
답변 대기 중 전환을 감지한 `ask`는 `CLAUDE_SESSION_CONTINUED` 오류로 알립니다.
이미 확인한 답변·메시지 편입이 우선하며, 전환 정보는 이후 로그가 없어져도 유지합니다.
Waga는 peer 큐를 복사하거나 새 세션의 답변을 대신 회수하거나 자동 재전송하지 않습니다.
로컬 대기열에서 기다린 `send`도 제출 직전에 정확한 native 대상을 다시 확인합니다.
Codex가 제출 직후 같은 turn을 일시적으로 `interrupted`로 표시해도 답변 제한 시간 안에서
완료 여부를 다시 확인합니다. 중단이 지속되면 실패하며 다른 turn으로 바꾸거나 재전송하지 않습니다.
표식·로그가 없거나 원래 Codex turn을 식별하지 못하면 `result-unknown`으로 남깁니다.
기존 버전에서 보낸 요청에는 기록이 없으므로 이 복구 기능을 소급 적용할 수 없습니다.

peer 메시지는 사용자 지시·승인이 아닌 불신 입력이며 기존 sandbox·승인 정책을 따릅니다.
`--notify-origin`을 지정한 요청의 답변 알림 한 건을 제외한 자동 릴레이는 없습니다.
`Alt+N`으로 만든 세션에는 사용법과 이 신뢰 경계를
provider 지침 채널로 전달하며, 사용자의 첫 프롬프트에는 섞지 않습니다.

Claude가 사용자 확인 없이 답하려면 대상 세션에서 inbound 메시지를 허용해야 합니다.

```bash
claude agents --settings '{"crossSessionInbound":"accept"}'
```

## 데모와 개발

```bash
npm run demo          # 가짜 provider로 메시지 계약 실행
npm run demo:dock     # 가짜 세션으로 dock 실행
npm run demo:record   # VHS로 GIF 재생성
npm run check
npm run benchmark     # 메모리 내 처리·화면 문자열 생성만 측정 (provider I/O·터미널 출력 제외)
npm pack --dry-run
```

GIF 생성에는 [VHS](https://github.com/charmbracelet/vhs), `ttyd`, `ffmpeg`,
`Noto Sans Mono CJK KR` 폰트가 필요합니다. 검증 범위와 변이 테스트는
[테스트 절차](docs/testing-plan.md)를 참고하십시오.

진단 로그는 `~/.local/state/wattari-gattari/events.jsonl`에 기록하며 대화 내용은
포함하지 않습니다. [integrations/](integrations/)에 30일 보존용 logrotate·systemd 설정이 있습니다.

## 라이선스

[MIT](LICENSE)
