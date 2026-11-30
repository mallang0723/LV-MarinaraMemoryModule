# 원작 0.39.2 앵커 검사 — 이식판 1.6.0-lv.5-v1

`3087e72` 원본을 입력으로 모든 코어 패치와 CSS·세계관 패널을 포함한 화면 패치를 실행했습니다. 아래 **135개 앵커 호출(138곳)**이 각각 지정된 횟수와 일치했습니다. 범위 패치는 시작·끝 앵커를 각각 1회 검사합니다. **원작 업데이트로 깨진 앵커 0, 고친 앵커 0, 새 앵커 0**입니다. `patch.mjs`의 runtime SHA-256을 새 원본으로 갱신했습니다. 자동 삽입 수정과 함께 가져온 외형 안내 조사 교정은 기존 `world looks macro wording: hint` 앵커에 `을 넣으면`까지 포함하고 결과를 `{{world_looks}}를 넣으면`으로 바꿉니다. 앵커 수와 기대 횟수는 그대로입니다.

변환은 `scripts/generate-core.mjs`·`scripts/build.mjs`가 vendor 원본을 읽고 생성 파일에만 적용합니다. 각 이름은 `src/memory/core-patch.mjs` 또는 `src/memory/ui/patch.mjs`의 실제 패치 이름입니다. 빌드 시 `replaceAnchor`·`replaceRange`가 횟수를 강제하여 원작의 다음 변경을 검출합니다.

| 대상 | 앵커 이름 | 종류 | 기대/실제 | 결과 |
|---|---|---|---|---|
| `scenes` | `scene time` | anchor | 1/1 | 통과 |
| `scenes` | `place note fallback` | anchor | 1/1 | 통과 |
| `scenes` | `scene weather` | anchor | 1/1 | 통과 |
| `scenes` | `event time` | anchor | 1/1 | 통과 |
| `scenes` | `fact time` | anchor | 1/1 | 통과 |
| `scenes` | `learned time` | anchor | 1/1 | 통과 |
| `scenes` | `inferred learned time` | anchor | 1/1 | 통과 |
| `scenes` | `later time` | anchor | 1/1 | 통과 |
| `scenes` | `state runtime import` | anchor | 1/1 | 통과 |
| `scenes` | `places runtime import` | anchor | 1/1 | 통과 |
| `scenes` | `keepsakes runtime import` | anchor | 1/1 | 통과 |
| `recall` | `recall scenes import` | anchor | 1/1 | 통과 |
| `names` | `names scenes import` | anchor | 1/1 | 통과 |
| `address` | `address scenes import` | anchor | 1/1 | 통과 |
| `address` | `address name pairs` | anchor | 1/1 | 통과 |
| `address` | `address name sound` | anchor | 1/1 | 통과 |
| `conflicts` | `recall scenes import` | anchor | 1/1 | 통과 |
| `conflicts` | `retain decisions across missing or merged facts` | anchor | 1/1 | 통과 |
| `conflicts` | `never prune exclusions` | anchor | 1/1 | 통과 |
| `conflicts` | `open conflict omissions` | anchor | 1/1 | 통과 |
| `conflicts` | `conflict omission notice` | anchor | 1/1 | 통과 |
| `conflicts` | `conflict notice view` | anchor | 1/1 | 통과 |
| `state` | `state preserve user cards` | anchor | 1/1 | 통과 |
| `state` | `state cap accounting` | anchor | 1/1 | 통과 |
| `state` | `state omitted notice` | anchor | 1/1 | 통과 |
| `state` | `state manual add` | anchor | 1/1 | 통과 |
| `places` | `places preserve user cards` | anchor | 1/1 | 통과 |
| `places` | `places cap accounting` | anchor | 1/1 | 통과 |
| `places` | `places omitted notice` | anchor | 1/1 | 통과 |
| `places` | `places manual add` | anchor | 1/1 | 통과 |
| `keepsakes` | `keepsakes preserve user cards` | anchor | 1/1 | 통과 |
| `keepsakes` | `keepsakes cap accounting` | anchor | 1/1 | 통과 |
| `keepsakes` | `keepsakes omitted notice` | anchor | 1/1 | 통과 |
| `keepsakes` | `keepsakes manual add` | anchor | 1/1 | 통과 |
| `reasons` | `preserve every recall mark` | anchor | 1/1 | 통과 |
| `trackers` | `manual trackers` | anchor | 1/1 | 통과 |
| `backup` | `recall scenes import` | anchor | 1/1 | 통과 |
| `service` | `service readJson not-loaded` | anchor | 1/1 | 통과 |
| `service` | `service keep raw content` | anchor | 1/1 | 통과 |
| `service` | `service fingerprint of stored text` | anchor | 1/1 | 통과 |
| `service` | `service clock reads stored text` | anchor | 1/1 | 통과 |
| `service` | `service engine import` | anchor | 1/1 | 통과 |
| `service` | `service recall budget` | anchor | 1/1 | 통과 |
| `service` | `meter askModel kind` | anchor | 1/1 | 통과 |
| `service` | `meter base kind` | anchor | 1/1 | 통과 |
| `service` | `meter light retry kind` | anchor | 1/1 | 통과 |
| `service` | `meter recall kind` | anchor | 1/1 | 통과 |
| `service` | `meter review kind` | anchor | 2/2 | 통과 |
| `service` | `meter tidy kind` | anchor | 1/1 | 통과 |
| `service` | `meter tidy2 kind` | anchor | 1/1 | 통과 |
| `screen` | `memory macro wording: {{기억}} 자리 채우기` | anchor | 1/1 | 통과 |
| `screen` | `memory macro wording: 지금 프리셋의 {{기억}} 자리에` | anchor | 1/1 | 통과 |
| `screen` | `memory macro wording: 이 방에서 기억 사용이 꺼져 있어 {{기억}} 자리에` | anchor | 1/1 | 통과 |
| `screen` | `full scene shelf time` | anchor | 1/1 | 통과 |
| `screen` | `iife open` | anchor | 1/1 | 통과 |
| `screen` | `ui css` | anchor | 1/1 | 통과 |
| `screen` | `theme css` | anchor | 1/1 | 통과 |
| `screen` | `version` | anchor | 1/1 | 통과 |
| `screen` | `translator glossary` | range | 1/1 | 통과 |
| `screen` | `fetch` | anchor | 1/1 | 통과 |
| `screen` | `active chat id` | anchor | 1/1 | 통과 |
| `screen` | `mount host` | anchor | 1/1 | 통과 |
| `screen` | `launcher handler` | anchor | 1/1 | 통과 |
| `screen` | `css order` | anchor | 1/1 | 통과 |
| `screen` | `speaker tags switch` | anchor | 1/1 | 통과 |
| `screen` | `speaker names switch` | anchor | 1/1 | 통과 |
| `screen` | `speaker names handler` | anchor | 1/1 | 통과 |
| `screen` | `effective memory window` | anchor | 1/1 | 통과 |
| `screen` | `connection placeholder` | anchor | 1/1 | 통과 |
| `screen` | `instant save` | anchor | 1/1 | 통과 |
| `screen` | `save fallback memory window` | anchor | 1/1 | 통과 |
| `screen` | `search needs the name table` | anchor | 1/1 | 통과 |
| `screen` | `search variants` | anchor | 1/1 | 통과 |
| `screen` | `search loop` | range | 1/1 | 통과 |
| `screen` | `wording connect` | anchor | 1/1 | 통과 |
| `screen` | `wording 404` | anchor | 1/1 | 통과 |
| `screen` | `wording room` | anchor | 1/1 | 통과 |
| `screen` | `wording font` | anchor | 1/1 | 통과 |
| `screen` | `wording embed mode` | anchor | 1/1 | 통과 |
| `screen` | `wording embed hint` | anchor | 1/1 | 통과 |
| `screen` | `wording embed manual` | anchor | 1/1 | 통과 |
| `screen` | `wording embed label` | anchor | 1/1 | 통과 |
| `screen` | `wording embed none` | anchor | 1/1 | 통과 |
| `screen` | `wording update` | anchor | 1/1 | 통과 |
| `screen` | `wording rail` | anchor | 1/1 | 통과 |
| `screen` | `wording intro` | anchor | 1/1 | 통과 |
| `screen` | `open state hook` | anchor | 1/1 | 통과 |
| `screen` | `clear room translations` | anchor | 1/1 | 통과 |
| `screen` | `translation request sequence` | anchor | 1/1 | 통과 |
| `screen` | `translation response sequence` | anchor | 1/1 | 통과 |
| `screen` | `translation error sequence` | anchor | 1/1 | 통과 |
| `screen` | `translation room owner` | anchor | 1/1 | 통과 |
| `screen` | `clear translations before room render` | anchor | 1/1 | 통과 |
| `screen` | `panel geometry owner` | anchor | 1/1 | 통과 |
| `screen` | `panel pointer owner` | anchor | 1/1 | 통과 |
| `screen` | `panel resize handles` | anchor | 1/1 | 통과 |
| `screen` | `panel layout help` | anchor | 1/1 | 통과 |
| `screen` | `panel reset control` | anchor | 1/1 | 통과 |
| `screen` | `confirm orphan deletion` | anchor | 1/1 | 통과 |
| `screen` | `confirm all orphan deletion` | anchor | 1/1 | 통과 |
| `screen` | `Lumiverse message selection` | range | 1/1 | 통과 |
| `screen` | `selection touch size` | anchor | 1/1 | 통과 |
| `screen` | `selection font size` | anchor | 1/1 | 통과 |
| `screen` | `world omission counts` | anchor | 1/1 | 통과 |
| `screen` | `conflict omission count` | anchor | 1/1 | 통과 |
| `screen` | `Korean omission notice` | anchor | 1/1 | 통과 |
| `screen` | `show all removed files` | anchor | 1/1 | 통과 |
| `screen` | `keep unchanged conflict rows` | range | 1/1 | 통과 |
| `screen` | `Korean backup file button` | anchor | 1/1 | 통과 |
| `screen` | `open backup file chooser` | anchor | 1/1 | 통과 |
| `screen` | `selected summary without duplicate source` | anchor | 1/1 | 통과 |
| `screen` | `compare selected summary with sources` | anchor | 1/1 | 통과 |
| `screen` | `hide blocks tag fields` | anchor | 1/1 | 통과 |
| `screen` | `hide blocks tag save` | anchor | 1/1 | 통과 |
| `screen` | `meter load on inject view` | anchor | 1/1 | 통과 |
| `screen` | `meter card in inject view` | anchor | 1/1 | 통과 |
| `screen` | `meter card` | anchor | 1/1 | 통과 |
| `screen` | `meter handlers` | anchor | 1/1 | 통과 |
| `screen` | `world status fetch` | anchor | 1/1 | 통과 |
| `screen` | `world get fetch` | anchor | 1/1 | 통과 |
| `screen` | `world send fetch` | anchor | 1/1 | 통과 |
| `screen` | `world looks macro wording: hint` | anchor | 1/1 | 통과 |
| `screen` | `world looks macro wording: preview heading` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: 프리셋에 <b>{{세계}}</b>를` | anchor | 2/2 | 통과 |
| `screen` | `world macro wording: 프리셋의 {{세계}} 자리에` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: title="켜면 {{세계}}에` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: 설정집에는 두고 {{세계}}에는` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: {{세계}}에 넣을 글자 수` | anchor | 2/2 | 통과 |
| `screen` | `world macro wording: {{세계}} 맨 끝 두 줄` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: {{세계}} 이름 표기` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: 합계는 {{세계}}에` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: 장면과 상관없이 {{세계}}에` | anchor | 1/1 | 통과 |
| `screen` | `world macro wording: <h3>{{세계}}에 들어갈 내용</h3>` | anchor | 1/1 | 통과 |
| `screen` | `world panel embed` | anchor | 1/1 | 통과 |
| `screen` | `iife close` | anchor | 1/1 | 통과 |

앵커 표 바깥의 기존 변환도 유지했습니다.

- `patchService`: `process.*`를 주입된 `hostProcess.*`로 바꾸고 사용자별 서비스 factory로 감쌉니다. 치환이 전혀 없으면 실패합니다.
- `patchCards`: 수동 추가 한도 guard를 찾은 뒤 위 표의 단일 앵커로 교체합니다. guard가 없으면 실패합니다.
- `scripts/build.mjs`: 백엔드 번들의 vectors `Buffer.from(text, "base64")`를 `atob` 바이트 변환으로 교체합니다. 정규식 앵커 기대 1/실제 1, 통과. vendor는 그대로입니다.
- 원작 화면에는 금지된 UUID 호출이 없어 관련 앵커는 없습니다. 기존 단일 `uid(ctx)` 어댑터와 1.3.0 프런트 번들 검사를 유지합니다.
