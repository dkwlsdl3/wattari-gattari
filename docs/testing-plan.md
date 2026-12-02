# 테스트 검증 절차

## 구획

| 구획 | 검증 계약 |
|---|---|
| 메시지 신뢰 경계 | 정확한 대상, 모호함·부재 거부, 요청 ID, 불신 입력, 무전달 |
| provider·통신·사용량 | 응답 페이지·상관관계, 상태·timeout, 연결 정리, 인증 실패·캐시 |
| 목록·순서·별칭 | 늦은 갱신, 일시 누락, 화면 소유권, 선택 유지, 저장 실패 |
| 실행·tmux·dock | 창 재사용, 재접속, 실패 정리, signal·종료 코드, 격리 프로세스 |
| CLI·진단·로그 | 잘못된 입력, 출력·종료 코드, 제어문자, 파일 권한·회전 |

호출 구현과 테스트를 대조하고, 결함은 수정 전 실패·수정 후 관련 테스트와 전체 회귀로 확인합니다.
검토 기록·당시 hash는 `test/mutation/*-review.json`, 활성 작업은 `TODO.md`, 완료 이력은 git에 둡니다.

## 일반 회귀

```sh
npm run check
npm run benchmark
npm pack --dry-run
git diff --check
```

벤치마크는 1,000개 세션의 메모리 내 처리·문자열 프레임 구성만 측정합니다.
provider·터미널 성능 측정은 아니며, tmux 통합 테스트의 skip 여부도 별도로 보고합니다.

## 선정 변이 재실행

```sh
node scripts/mutation-check.mjs lifecycle /absolute/new-lifecycle-report
```

이 도구와 아래의 기록 조회는 테스트 소스가 있는 Git 체크아웃에서 실행합니다.
구획은 `messaging`, `provider`, `overview`, `lifecycle`, `cli`, `title`, `preview`이며 출력은 존재하지 않는 절대 경로입니다.
실행기는 임시 복사본에 `test/mutation/cases.json`의 변이를 적용합니다.
원본 checkout·사용자 세션은 변경하지 않으며 Node 외 추가 의존성은 없습니다.

- 정상 baseline → 각 변이의 구문·관련 테스트 → 생존 변이의 전체 테스트 → 복구 baseline 순서로 확인합니다.
- 일반 실패·테스트 timeout·프로세스 timeout·runner 오류를 구분합니다.
- TAP 원본, Node 테스트 이벤트의 JSON 요약, 명령·Node 버전·timeout과 source/test/lockfile hash를 `report.json`과 함께 보존합니다.
- 각 변이가 실제 테스트 실패로 검출되면 종료 코드 0을 반환합니다. 생존·타임아웃·실행 오류가 남으면 실패로 반환합니다.
- 자동 생성된 검토 기록은 hash 대상에서 제외합니다. 테스트와 구현은 제외하지 않습니다.

선정 결함 주입이므로 StrykerJS 결과와 점수를 합산하지 않습니다.
신규 분기는 사례를 추가하거나 Stryker 실행 범위를 다시 선정합니다.

## 결과를 재사용할 조건

`npm run mutation:status`는 저장소의 검토 기록과 현재 입력 해시·Node 버전을 읽기 전용으로
비교합니다. 최신성(기록과 일치·재검증 필요·자료 부족)과 검출·생존·타임아웃을 따로 표시합니다.
상세 JSON은 `npm run mutation:status -- --json`, 추가 실행 결과는
`npm run mutation:status -- --report /absolute/report.json`으로 조회합니다 (`--report` 반복 가능).
변이 테스트는 실행하지 않으며, 오래된 기록을 현재 통과로 간주하거나 중복 결과를 합산하지 않습니다.
개별 사례 기록이 없으면 미실행이 아닌 **증거 없음**입니다. 테스트별 검출 기여도는 계산하지 않습니다.
새 파일·해시·환경 정보가 누락되면 일치로 판정하지 않으며 외부 환경은 별도 검증 대상입니다.

통과해도 테스트를 동결하지 않습니다. 구현·테스트·공유 의존성·lockfile·Node·검증 설정이
바뀌면 관련 구획을 재실행합니다. 영향이 불명확하면 모든 구획을 실행하고 신뢰 경계의
Stryker 범위도 재검토합니다. runner 오류와 미실행은 통과가 아닙니다.

네이티브 모델의 실제 응답, Claude 최종 답변 상관관계, 외부 OAuth 서비스,
동시 다중 프로세스의 저장 충돌은 격리 fixture 테스트만으로 입증되지 않습니다.
실제 provider 검증은 `waga-proof-*` 폐기용 세션에 한정하고 별도 결과로 기록합니다.
