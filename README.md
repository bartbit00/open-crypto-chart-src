# OPEN CRYPTO CHART

설치와 로그인 없이 브라우저에서 바로 쓰는 코인 차트 터미널입니다. 서버 없이 정적 파일만으로 동작하며, 거래소 공개 API를 브라우저에서 직접 호출합니다.

[KLineChart](https://github.com/klinecharts/KLineChart)와 [KLineChart Pro](https://github.com/klinecharts/pro)를 바탕으로 만든 파생 프로젝트입니다. TradingView, BFox, 각 거래소와는 무관한 독립 오픈소스입니다. ([NOTICE](./NOTICE))

> **English summary**: A serverless, static crypto chart terminal derived from KLineChart Pro (Apache-2.0). Perpetuals and spot from Binance, Bybit, OKX, Bitget, Hyperliquid, Upbit and Bithumb plus TradFi perpetuals, synthetic kimchi-premium / gap / ratio charts, 1–8 pane workspaces, screener, price alerts, and URL-hash chart sharing. Run `npm ci && npm run dev`. Not investment advice. Independent project, not affiliated with TradingView, BFox or any exchange. Deployers are responsible for complying with exchange API terms.

## 주요 기능

**시장 데이터**
- Binance 무기한·현물, Bybit 무기한, OKX 무기한 스왑, Bitget USDT 무기한·현물, Hyperliquid 무기한, Upbit·빗썸 원화 현물
- 거래소가 상장한 TradFi 무기한(주식·ETF·원자재 등)
- 합성 차트: 김치프리미엄(`KIMP`), 거래소 간 선물 갭(`GAP`), 상대강도 비율(`RATIO`)
- 한글·영문·초성 종목 검색, 여러 관심종목 목록

**작업판**
- 1·2·3·4·6·8분할 워크스페이스, 배치 프리셋 저장
- 분할 화면 간 종목·주기·십자선 동기화, 같은 종목의 작도 동기화
- 작도 도구, 롱·숏 손익비 도구, 실행 취소, 바 리플레이, 지표
- 라이트·다크 테마, 글로벌(초록/빨강)·한국식(빨강/파랑) 색상

**스크리너와 복기**
- 코인·TradFi 무기한 스크리너 (Binance·Bybit·OKX·Bitget·Hyperliquid·빗썸), 프리셋과 조건 필터, URL로 조건 보존
- 경량 미니차트 격자
- `[` `]` 키로 관심종목이나 스크리너 결과를 순서대로 복기 (리플레이 중에는 봉 이동)

**알람·공유·백업**
- 가격 알람 v2: 상향·하향 돌파, 1회·반복, 차트에서 알람선 끌어 옮기기
- `#share=` 링크로 종목·지표·작도 공유. 받은 쪽은 내용을 검사한 뒤 불러옵니다
- 워크스페이스·배치·관심종목·알람·작도 전체 백업과 복원(JSON)

데이터는 사용자의 브라우저(localStorage)에만 저장됩니다. `?` 키를 누르면 단축키 목록이 열립니다.

## 빠른 시작

Node.js 18 이상이 필요합니다.

```bash
npm ci
npm run dev      # 개발 서버
npm test         # 단위 테스트
npm run build    # 라이브러리(dist), 단독 번들(dist-standalone), 앱(dist-app)
npm run preview  # 빌드한 앱 확인 (4173 포트)
```

## 환경변수

`.env.example`을 `.env.local`(개발) 또는 `.env.production.local`(배포 빌드)로 복사해 고칩니다. 값은 빌드 결과물에 포함되므로 비밀값을 넣지 마세요.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `VITE_APP_TITLE` | `OPEN CRYPTO` | 상단 바와 탭 제목 |
| `VITE_WATERMARK` | `OPEN CRYPTO TERMINAL` | 차트 워터마크 문구 |
| `VITE_ENABLE_REFERRAL` | `false` | `true`면 페이백·수수료 패널 표시 |
| `VITE_SHARE_BASE_URL` | 현재 접속 주소 | 공유 링크 기준 주소. localhost에서는 원 프로젝트 공개 데모 주소를 씁니다 |

## GitHub Pages에 직접 배포하기

1. 배포 전용 저장소를 하나 만듭니다. 대상 브랜치는 **강제 푸시로 덮어쓰므로** 소스 저장소를 지정하지 마세요.
2. 아래처럼 실행합니다. 커밋 이름과 이메일은 공개되니 noreply 주소를 권장합니다.

```bash
DEPLOY_REPO=your-name/your-chart \
DEPLOY_GIT_NAME=your-name \
DEPLOY_GIT_EMAIL=your-name@users.noreply.github.com \
npm run deploy
```

3. 저장소의 Settings → Pages에서 해당 브랜치를 게시 소스로 선택합니다.

`DEPLOY_BRANCH`를 생략하면 `main`을 씁니다. `DEPLOY_REPO`가 비어 있으면 안내만 출력하고 종료합니다.

## 라이브러리로 사용하기

`npm run build:lib` 결과물(`dist/`)을 가져다 `KLineChartPro`를 다른 페이지에 넣을 수 있습니다. 예시는 [`examples/embed-rebate-demo.html`](./examples/embed-rebate-demo.html)을 참고하세요.

거래소는 `ExchangeAdapter`로 추가합니다. `registerExchangeAdapter(adapter)`를 부르면 검색·차트·공유·백업에 반영되고, `fetchCatalog`·`fetchTickers`·`screener`를 채운 만큼 카탈로그·관심종목 시세·스크리너에도 나타납니다. 내장 어댑터는 `src/datafeed/exchanges/`에 파일 하나와 `index.ts`의 등록 한 줄로 추가합니다.

## 데이터 출처와 한계, 면책

- **출처**: Binance·Bybit·OKX·Bitget·Hyperliquid·Upbit·빗썸의 공개 REST/WebSocket API를 사용자의 브라우저가 직접 호출합니다. 프로젝트가 운영하는 중계 서버는 없습니다. 거래소 장애, 호출 제한, 지역 차단, API 변경에 따라 데이터가 비거나 늦을 수 있습니다.
- **거래소별 한계**: Hyperliquid는 주기마다 최근 5,000봉까지만 주고, 주봉은 목요일 시작·월봉은 30일 단위이며 펀딩비는 1시간 기준입니다. Bitget 토큰화 주식 현물은 목록에서 뺐습니다. 빗썸은 캔들 스트림이 없어 현재가로 마지막 봉을 갱신하고, 일·주·월봉은 한국 시간 0시 기준입니다.
- **TradFi 무기한**: 거래소의 파생상품 가격이며 실제 주식·원자재 시장 시세가 아닙니다. 상장한 지 얼마 되지 않아 과거 데이터가 짧고, 기초 시장 휴장 시간에는 괴리가 커질 수 있습니다.
- **합성 차트**: 서로 다른 시세와 환율을 계산한 참고값입니다. 실제 체결 가능한 가격이 아닙니다.
- **알람**: 브라우저에서만 동작합니다. 창(탭)을 닫거나 기기가 절전 상태가 되면 울리지 않습니다. 백그라운드 탭에서는 늦을 수 있으므로 손절 등 중요한 주문 대용으로 쓰지 마세요.
- **투자 조언 아님**: 지표, 스크리너, 계산기 결과는 참고용이며 매매 권유가 아닙니다. 투자 판단과 손실 책임은 사용자에게 있습니다.
- **거래소 약관**: 각 거래소 API 이용약관 준수, 시세의 상업적 이용·재배포 허용 여부 확인은 배포자의 책임입니다. 이 라이선스는 거래소 데이터에 대한 권리를 주지 않습니다.

## 라이선스

[Apache License 2.0](./LICENSE). 파생 관계와 귀속 고지는 [NOTICE](./NOTICE)에 있습니다.
