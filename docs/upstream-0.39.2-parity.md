# 원작 0.39.2 (`3087e72`까지) 동등성 표 — 이식판 1.6.0-lv.5-v2

## 없음·대역 (먼저 확인)

이번 업데이트에서 빠진 새 기능·버튼·화면은 없습니다. 연결 끊김 복구의 호스트 입구는 아래 대역으로 연결합니다. 이전 판의 제외·호스트 차이도 함께 표시합니다.

| 원작 기능 (버전) | 판정 | 비고 |
|---|---|---|
| 연결 끊긴 답변의 기억 자동 정리 복구 (0.39.1, `1bfa272`) | 대역(호스트 입구), 원작 서버 코드 있음 | Marinara의 SSE `close`·상태 조회·`onResponse`는 vendor에 그대로 있습니다. Lumiverse에서는 기존 백엔드 `GENERATION_ENDED` → `refreshTail(30)` → `processChat(reason: reply)`가 화면 연결과 독립적으로 동작합니다. 새 `tests/reply-recovery.test.js`가 화면 전송 실패·메시지 이벤트 누락·중복 완료·재생성된 답변·저장 내용 불변을 검증합니다. 새 조회는 추가하지 않으며 복구 중 조회는 tail 30만 사용합니다. 최신 답변은 다음 메시지가 생길 때 기억으로 확정하는 원작 규칙을 유지합니다. 원작 복구 함수 자체는 `test-disconnected-reply.cjs`로 생성·번역 대기, 상태 재시도, 비활성·오류·중단을 검증합니다. |
| 세계관 칸 패널을 설정집 v0.8.4-beta로 다시 복사: 정리 모델 고르기(만들기 창에서 고르고, 안 골랐으면 맨 위 안내 띠) (`3bbdee1`) | 있음(Lumiverse판 세계관 설정집 설치 시) / 없으면 대역(칸 숨음) | `world-panel.orig.js`를 바이트 교체, 앵커 패치 4개 그대로 맞음. 패널이 쓰는 `/api/world-archive/*` 경로에 새 것은 없음(연결 목록은 기존 `connections` 호출) |
| 세계관 설정집 연동 v2 서버쪽: 처음부터 아는 사이 줄, 설정집 종, 이름 쌍 (0.37.0) | 있음(설정집 설치 시) / 없으면 대역 | `worldlink.cjs`·서비스 코드는 그대로. 연동은 `globalThis.__marinaraWorldArchive.api`가 있어야 켜지는데, 1.5.0-lv.2부터 Lumiverse판 세계관 설정집이 설치돼 있으면 어댑터가 그 거울을 설정집 응답으로 채움(`src/adapter/world-archive.js`). 설정집이 없으면 거울이 생기지 않아 원작이 설정집 없는 환경에서 하는 그대로(지시문이 연동 없을 때와 같음) |
| 「세계관」 칸 (설정집 화면을 기억 서재 안에 열기) (0.37.0, 화면은 설정집 v0.7.6 = 원작 `ed8a03f`) | 있음(Lumiverse판 세계관 설정집이 설치된 경우), 없으면 대역(칸 숨음) | 화면 원본 `world-panel.orig.js`를 바이트 고정해 원작 `build.py`와 같은 래퍼로 붙임. 1.5.0-lv.2부터 `/api/world-archive/*`를 rpcPool로 설정집에 넘김(`src/adapter/world-archive.js`). 칸 표시는 설정집 `status` 응답에 따름 |
| 「설정집 연동」 방별 스위치·설정집 없는 사용자에게 묻지 않기 (0.37.1) | 있음(설정집 설치 시) / 없으면 대역 | 거울 `globalThis.__marinaraWorldArchive.api`를 설정집 응답으로 채움 |
| 젬4(Gemma 4) 연결에 추론 low 요청 (0.38.2) | 없음(관리자 결정: 호스트 설정에 맡김) | 추론 세기는 Lumiverse 연결·프리셋에서 정하고 기억 서재는 `reasoning`을 붙이지 않음(원작 vendor 계산은 남아 있으나 호스트로 넘기지 않음) |
| 설치기 mm 컨테이너 수정 (`cd614e9`) | 없음 (Marinara 전용) | `install.sh` |
| 원작 시험 `tests/test-library-names-group.mjs`(happy-dom, 원작 번들 읽음) | 없음 (시험만) | `test-library-folds.mjs`와 같은 이유. 같은 화면 동작은 브라우저 QA로 갈음 |
| Marinara 설치기·`marinara-memory-runtime.cjs`·`memory-cli`·배포 zip·스크린샷 | 없음 (Marinara 전용) | 0.35.2 이식 때와 같은 범위 |

## 이번 통이식

| 원작 기능 (버전) | 판정 | 비고 |
|---|---|---|
| 메시지 중간 `(OOC: …)`·`[OOC: …]`·`((…))` 제외, 원문 지문 유지 (`a8b34bd`) | 있음 | `ledger.cjs` 원본 그대로. 사용자 메시지의 닫힌 OOC만 제외하고, 장면·장부 프롬프트도 반영. `test-ooc.cjs`·`test-speech-marks.cjs` |
| 긴 사용자 진행 지시로 장면 정리가 멈추는 문제 (`a8b34bd`) | 있음 | 최소 대화 단위까지 재시도한 경우에만 사용자 인용 누락을 허용. 캐릭터 답변 인용은 계속 필수. `scenes.cjs`·`service.cjs`, `test-scene-coverage-retry.cjs` |
| 시뮬레이터 새 인물의 자모·무리·묘사·관사·역할 낱말 필터 (`7ade085`) | 있음 | `simulator.cjs`·`service.cjs` 원본 그대로. 기존 이름은 자동 삭제하지 않음. `test-cast-cleanup.cjs`, 갱신된 캐릭터 RP 지시문 스냅샷 |
| 이름 정리 › 목록 정리: 쓰인 곳 없음·인물이 아닐 수 있음·목록에서 빼기·모두 빼기·뺀 이름 되돌리기 (`7ade085`) | 있음 | runtime과 deliverable을 바이트 그대로 보관. 원작 문구·DOM·버튼·두 번째 누름 확인 유지. 기억의 본문 보존·카드/사용자/내레이터 보호·재등록 방지·복원을 원작 서버 시험으로 검증. 원작 UI 시험의 표시·클릭·요청 검증을 `test-library-cast-cleanup.cjs`에 옮겨 실제 production UI 패치와 함께 실행 |
| 카드 직접 고침을 지운 뒤 사용되지 않는 이름의 목록 정리 안내 (`7ade085`) | 있음 | `stateReset` 원작 화면 처리 그대로, 새 이름 API 조회와 안내 문구 유지 |
| 원작 버전 0.39.2와 화면 배포물 (`3087e72`) | 있음 | 코어 24개·화면 5개 SHA-256와 전체 커밋 핀. `tests/original.test.js`에서 원작 build.py 방식으로 runtime/CSS/버전/세계관 패널을 합친 결과가 `extension.orig.js`와 같은지 검사. 각 원본 변조도 검출 |

원본 위치: `src/memory/core/*.cjs`, `src/memory/ui/*.orig.*`. 원작 업데이트로 깨진 앵커·새 앵커는 없습니다. 외형 안내의 기존 표시 문구 앵커에는 조사 교정을 함께 반영했으며, 모든 앵커가 지정 횟수로 적용됩니다. [개별 앵커 검사표](upstream-0.39.2-anchors.md)에 적용 횟수와 예외 변환을 기록했습니다.

## 기존 기능 유지

0.35.2 이후의 기존 기능입니다. 그 이전 표는 [upstream-0.35-map.md](upstream-0.35-map.md)와 CHANGELOG 1.4.0을 참조합니다.

| 원작 기능 (버전) | 판정 | 비고 |
|---|---|---|
| 자동 삽입 radio 위치·외형 매크로 조사 수정 (1.6.0-lv.5-v2) | 자체 기능·빌드 시 표시 문구 패치 | 앞 category 표지로 삽입 위치를 판단하고 연속된 radio 분류를 위로 벗어남. 일반·checkbox 배치와 기존 블록 활성 상태를 보존하며 `tests/preset-auto-insert.test.js`에서 호스트 조립 정규화 전후를 검증. 기존 `world looks macro wording: hint` 앵커에 조사를 포함해 `{{world_looks}}를 넣으면`으로 교정. 원본 바이트·인터셉터 유지, `tests/world-tab.test.js`·`tests/dist-frontend.test.js`로 생성 화면·배포 번들 검사 |
| 화면 매크로 영문 표기 (1.6.0-lv.4-v4) | 빌드 시 표시 문구 패치 | `src/memory/ui/patch.mjs`: 기억 서재 문구 앵커 3개(`{{memory_ledger}}`), 내장 설정집 `world-panel` 앵커 11개·13곳(`{{world}}`), 외형 안내·미리보기 제목 앵커 2개(`{{world_looks}}`, 중복 별칭 안내 제거). 안내·라벨·title·aria-label·미리보기 제목만 변경. 원본 SHA-256·인터셉터 그대로, `tests/world-tab.test.js`로 패널의 나머지 바이트 보존, `tests/dist-frontend.test.js`로 생성 화면·배포 번들의 영문 표기와 실제 기억 매크로 이름 일치 검사 |
| 프리셋 자동 삽입 (1.6.0-lv.4-v3) | 자체 기능(이식판) | `preset-auto-insert.js`·`preset-status.js`로 내 Loom 프리셋에 기억 블록을 자동 삽입(기본 ON). `presets` 권한·확장 상태·매크로 등록 확인, 사용자별 소유 ID 기록, 직접 편집한 블록 보존·리비전 충돌 재시도. 요청·블록 ID는 기존 `uid` 헬퍼 재사용. `tests/preset-auto-insert.test.js`로 검증 |
| 프런트엔드 UUID 호환성 (1.6.0-lv.3) | 자체 기능(이식판) | `src/shim/marinara.js`의 단일 `uid(ctx)` 헬퍼가 `ctx.uuid.v4()`를 우선 사용하고, 없는 1.2.5 개발판에서는 `crypto.getRandomValues`로 RFC 4122 v4 생성. `createLink(ctx)`가 요청 ID 생성에 컨텍스트 전달. 원본 UI에 해당 호출이 없어 추가 빌드 앵커 패치 없음(원본 바이트 불변). `tests/shim.test.js`와 `tests/dist-frontend.test.js`로 호스트 API·HTTP 대체 경로·번들 직접 접근 금지 검증 |
| 떠다니는 버튼 표시 설정 (1.6.0-lv.2) | 자체 기능(이식판) | 서랍 설정 카드에 기본 ON 스위치. `floatingButton`을 기존 사용자별 `settings.json`에 저장하고 즉시 반영. `patch.mjs`의 런처 브리지에서 원본 런처 생성·드래그를 유지하며 `src/adapter/launcher.js`가 표시만 제어(원본 바이트 불변). OFF여도 메뉴·서랍으로 열기 가능. 설정 재로딩·사용자 격리·빠른 전환·저장 실패 테스트 포함 |
| 입력창 메뉴 `기억 서재`·서랍 탭 `기억`으로 열기 (1.6.0-lv.2) | 자체 기능(이식판) | `src/adapter/entries.js`를 `frontend.js` → `shell.js`에서 연결. 기존 `openMemory`·`isOpen` 재사용, 열린 창 유지. 서랍 설정 카드 유지, 탭 ID `memory-library`로 설정집과 구분. Lumiverse 1.2.5·1.3.0의 API 유무 확인·실패 무시·해제 시 등록 정리. `tests/entries.test.js` |
| 이름 정리: 여러 이름 한꺼번에 묶기(기준 이름 하나에 최대 40개, 미리 보기 → 적용, 한 번에 되돌리기, 기본은 이름 칸만·글까지는 선택) (0.39.0) — 이름 정리 | 있음 | `names.cjs`·`service.cjs`(`names/group-preview`·`group-apply`) 그대로, 화면 그대로. 시험 `tests/upstream/test-names-group.cjs` 통과 |
| 이름 정리: 같은 사람 찾기(기억 모델이 모르는 이름이 쓰인 자리를 읽고 인물과 짝지어 제안, 사용자가 하나씩 합치거나 치움) (0.39.0) | 있음 | 새 모델 호출 `names/model-same`은 원작 `askModel`이 그대로 부르고, 이식판의 기존 어댑터 `chatComplete` 경로로 나감(호출 종류 표시는 기본 「정리」). 추론 설정은 덮어쓰지 않음(관리자 결정). 결과는 원작처럼 서버가 떠 있는 동안만 보관 |
| 인물별 이름: 사람에게 잘못 묶인 다른 이름 떼기·기억에 아직 없는 이름 더하기 (0.39.0) | 있음 | `names/alias` |
| 세계 시뮬레이터 모드, 방마다, 기본 꺼짐 (0.36.0) — 설정 › 이 방 › 기억 관리 모드 | 있음 | `simulator.cjs`·`ledger.cjs`·`scenes.cjs`·`service.cjs` 그대로, 화면 그대로 |
| 시뮬레이터 인물 40명 한도·한 글자 이름·두 표기 한 사람·설명으로만 불리는 사람 제외 | 있음 | 원작 시험 `test-simulator-mode` 통과(캐릭터 RP 지시문 스냅샷 동일 포함) |
| 반려동물 수첩, 방마다, 기본 꺼짐 (0.36.1) — 설정 › 추가 기능 | 있음 | `petnotes.cjs`·`features.cjs`(`petNotebook`). 수첩 호출도 토큰 계량의 「정리」로 셈 |
| 이름 자동 합치기·합친 기록에서 하나씩 되돌리기 (0.35.4) — 이름 정리 | 있음 | |
| 영어 기억 한국어 검색, 영어 흔한 낱말 거르기, 단어장 이름 표기 따르기 (0.35.3) | 있음 | 한국어 번역 검색은 원작 것을 따름(이식판 자체 구현은 접음). 이식판 전용 「이름 표기 확장 검색」(이름 표·호칭 사전 짝)만 위에 얹힘 |
| 장면 끝 번호 너그럽게 읽기 (`a26b545`) | 있음 | |
| 인물별 사람마다 카드 두 구역 (설정집에서 / 이 방의 기억) (0.38.0) | 있음(「이 방의 기억」), 「설정집에서」 구역은 설정집이 방에 연결됐을 때 | 원작 동작 그대로 |
| 답이 장면 정리를 기다려 멈추던 것 고침 (0.37.2) | 있음 | `test-reply-wait` 통과 |
| 트래커 날짜가 달력 날짜가 아닐 때·과거로 바로잡을 때 따라감·잘못 정리된 장면 바로잡기 (0.38.1) | 있음 | `test-tracker-days` 통과 |
| 작중 날짜 직접 바로잡기(설정 → 작중 날짜), 「메시지 글에서도 날짜 읽기」 스위치, 20xx 아닌 연도, 시간 건너뛴 뒤 최근 생활 (0.38.2) | 있음 | |
| 상태창 여덟 자리 숫자를 날짜로 읽지 않기 (0.38.3) | 있음 | `test-date-fixes` 통과 |
| 새로 그려도 펼친 항목·읽던 자리 유지, 「끝난 일로 닫기」 첫 누름에 접히지 않기 (0.38.3) | 있음 | 화면 원본 그대로. 원작 전용 시험 `test-library-folds.mjs`(happy-dom, 원작 번들 읽음)는 가져오지 않았고 브라우저 QA로 갈음 |
| 지운 호칭 다시 만들지 않기·「지운 호칭」 되살리기·호칭 아닌 말 거르기 (0.38.3) | 있음 | `test-address-book` 통과 |
