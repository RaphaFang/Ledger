# 旅行與日常記帳 App

記帳當下就記清楚「誰付的」「算誰的」「屬於哪一類」，結束後不用再把整份筆記貼給 AI 重算。

手機優先的網頁，電腦也能用。帳目存在自己主機上的一個 `duck.db`。

## 在自己電腦上跑

需要 Node 22.9 以上。

```bash
npm install
npm start
```

打開 http://localhost:3000 。沒有設定寄信時，登入碼會印在終端機。

```bash
npm test
```

## 用 Docker 跑

映像檔用 Alpine，下載大小約 55MB，執行時約用 50 到 90MB 記憶體。帳目存在容器外的 `data/duck.db`，更新、重啟或重建容器都不會消失。

```bash
cp .env.example .env
```

打開 `.env` 填 `ALLOWED_EMAILS` 和寄信設定。只在自己電腦試用時，把 `SMTP_URL` 那行刪掉，登入碼會出現在 `docker compose logs`。

```bash
docker compose up -d --build
docker compose logs
docker compose down
```

打開 http://localhost:3000 。`data` 資料夾就是全部的帳，不要刪，也不要在 app 執行時搬動它。

容器只開給本機連線。放上雲端主機時，前面要再加一層 HTTPS，例如 Caddy。

在 Apple 晶片的 Mac 上替一般雲端主機打包：

```bash
docker build --platform linux/amd64 -t ledger .
```

## 備份與還原

`.env` 填好 `SMTP_URL` 和 `BACKUP_TO` 後，app 每天會把所有帳本寄到 `BACKUP_TO`，附件是 `ledger-日期.json.gz`。沒有變動的日子不寄，寄失敗會每小時重試。

備份包含帳本、成員 email 和每一筆帳，不包含登入狀態，所以還原後要重新登入。最多可能少最近一天的帳。

還原只能放進空的資料庫，不會蓋掉現有的帳：

```bash
docker compose down
mv data data-old
docker compose run --rm -T app node backup.js < ledger-2026-12-25.json.gz
docker compose up -d
```

## 架構

```text
手機、電腦瀏覽器  →  server.js  →  data/duck.db
                         ↓
                 Frankfurter 匯率
```

| 檔案 | 內容 |
|---|---|
| `server.js` | 登入、權限、帳本與帳目 API、匯率查詢 |
| `db.js` | 開啟 DuckDB 和建立資料表 |
| `backup.js` | 每日備份信和還原指令 |
| `public/core.js` | 結算、類別拆分、時區計算，前後端共用 |
| `public/app.js`、`style.css` | 畫面，沒有使用框架 |

`duck.db` 一次只能由一個程式開啟，所以只跑一份 `server.js`，也不要把檔案放在 Google Drive、iCloud 或 Dropbox 的同步資料夾。

## 放上雲端

用 Fly.io，一台 512MB 的機器加 1GB 硬碟，放在法蘭克福。設定都在 `fly.toml`，網址會是 https://ledger-c25203.fly.dev 。

費用是 2026 年 12 月查的：機器每月約 4.3 美元，硬碟 0.15 美元。[免費方案](https://docs.fly.io/about/pricing)綁信用卡後每月含 5 美元用量，所以預計不用付錢，超過的部分會收費。

### 第一次

1. 在 https://fly.io 註冊，綁信用卡，選 Free 方案。
2. 在 Google 帳號建立「應用程式密碼」，需要先開兩步驟驗證。
3. 打開 `.env.fly`，把密碼和 email 填進去。`SMTP_URL` 裡 email 的 `@` 要寫成 `%40`，密碼不要有空格。這個檔案不會進 git，也不會進映像檔。
4. 依序執行：

```bash
brew install flyctl
fly auth login
fly apps create ledger-c25203
fly volumes create ledger_data --region fra --size 1 --yes
fly secrets import --stage < .env.fly
fly deploy --ha=false
```

一定要保留 `--ha=false`。`duck.db` 只能由一台機器開啟，多開一台會變成兩份不同的帳。

### 之後

```bash
fly deploy --ha=false
fly logs
```

| 設定 | 說明 |
|---|---|
| `ALLOWED_EMAILS` | 可以登入的 email，用逗號分隔。被加進帳本的人會自動可以登入。上線時沒填，程式不會啟動 |
| `SMTP_URL`、`MAIL_FROM` | 寄登入碼用的信箱。沒填時登入碼會出現在 `fly logs` |
| `BACKUP_TO` | 每天收備份的信箱。沒填就不寄備份 |

備份：除了每天寄到信箱的那份，Fly 也會每天自動備份硬碟，保留 5 天。

## 記帳規則

### 設定

- **Trip**：選預設貨幣、結算貨幣、旅行人數與成員
- **Daily**：選預設貨幣、結算貨幣、平常所在時區
- 成員填了 email，就能用那個 email 登入同一本帳
- 結算貨幣預設台幣，帳本建立後不能改，因為每筆匯率都是換算成它

### 每一筆

| 欄位 | 說明 |
|---|---|
| 名稱 | 可以中英文混寫 |
| 金額、貨幣 | 記原幣，自動帶入預設貨幣 |
| 類別 | 可以不填，會列在 Uncategorized |
| 誰付的、算誰的 | 一個人時自動填自己，超過一個人時一定要選 |
| 匯率 | 依消費日期自動帶入，可以手改 |
| 時間 | 同時記消費地時間和平常所在時區的時間，後者用來對照信用卡 |

### 匯率

來源是 [Frankfurter](https://frankfurter.dev)，每筆都標明來源與日期。這是參考匯率，不是銀行牌告價。台灣銀行的牌告沒有 DKK、PLN、CZK、HUF，所以沒有用它。想要和信用卡帳單一致，就在那一筆改成銀行實際的匯率，來源會標成 Manual。

### 結算

- **已付**：這個人先付出去的錢加總
- **應負擔**：個人支出算全額，共同支出除以人數
- **差額** = 已付 − 應負擔。正數要收錢，負數要付錢
- 除不盡的 0.01 會寫明算在誰身上
- 共同支出除以帳本裡的所有人，中途加人會連之前的共同支出一起重新平分

波羅的海那趟的實際數字，也是自動測試的一部分：

```text
第一步：各自付了多少
  F 已付    12635.65
  Y 已付    10869.01
  合計      23504.66

第二步：除以人數
  23504.66 ÷ 2 = 11752.33

第三步：已付減應負擔
  F  12635.65 − 11752.33 = +883.32
  Y  10869.01 − 11752.33 = −883.32

結果：Y 轉給 F 883.32 DKK
```

### 個人實際花費

自己的個人支出，加上共同支出中自己分攤的部分。誰先墊錢不影響這個數字。

### 類別

一條規則可以把一筆帳按比例拆到多個類別，例如 Supermarket 是 50% Food、50% Drinks。改規則會套用到同一本帳裡已經記的帳。

## 還沒做

- AI 自動歸類
- 同時並列多種結算貨幣
- 沒有網路時記帳
- 每一筆各自選擇由哪幾個人平分
