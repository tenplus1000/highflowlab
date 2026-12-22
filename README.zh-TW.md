![highflowlab — Rap theory, on a grid.](assets/cover.png)

# highflowlab

[English](README.md) · 繁體中文

**學院派饒舌寫歌器：把饒舌理論放進格子裡。**

照實際饒出來的樣子寫一段詞：每一拍是一格，每一格切成你要的幾個位置，每個字坐進一個位置。
載入你的 beat、對好第一拍，播放時格子跟著亮，同一頁既是筆記本也是卡拉 OK。

## 現在能做的

- 一列 4、8 或 16 拍；小節交替上色，格子填得越滿顏色越深
- 每一拍可以切成 1–8 個位置；留空的位置就是休止
- 每拍打字：漢字一字算一個，英文一個單字算一個（用 `-` 拆開，例如 `Ex-plain`），
  注音到聲調記號為止算一個，`_` 是休止
- 節拍器和你自己的 beat 走同一個時鐘；拖動波形設定第一拍落在哪裡
- 播放時，你正在聽的那個字會亮起來
- 播放中頂端會留一條細列：停止、目前位置，以及可以點了跳過去的段落標籤
- 合併拍子（J）：選同一小節裡相鄰的幾拍，它們變成一格，位置平均分散在這幾拍上
  （2 + 3 個位置 → 5 個橫跨兩拍），字就會落在拍子之間；在合併過的格子上按 J 會拆回去
- 魔術數字：選幾拍，按 M 輸入每拍分到幾個字（442）；每拍一個數字、加起來等於字數時，
  這幾拍會照數字精確重新分組
- 標出誰唱：加入歌手（名字和顏色），選一位再刷過拍子；每拍會用一條色帶標出歌手
- 合併同一首的另一個檔案（合作者的，或另一個 take）：只有一邊有的拍子會補進來，相同的詞只算一次，
  兩邊唱不同詞的拍子會顯示成兩個聲部；在拍子編輯器裡可以把任一聲部設成主聲部或刪掉
- 標押韻：選一組（要幾組都行）再刷過字；連在一起的幾個字算一個多音節韻，一個字可以同時屬於好幾組。
  跟歌一起存檔
- 播放時，標好的押韻會像饒舌節目那樣在格子旁邊彈出計數：「雙押 ×3」，同一組下次押到（第一個字唱完時）
  就跳成 ×4；標記看得出來的押法會寫在前面（句首、跳押、句內、連韻、隔句；一小節算一句），
  連續兩拍以上的三連音也會計數。工具列在右邊，播放時收成一個方格，計數疊在它下面
- 匯出一小節一行的草稿；歌存成／開啟 `.hfl.json`

## 怎麼跑

不用建置。把資料夾架起來、打開就好：

```sh
python3 tools/serve.py 8130
# then open http://127.0.0.1:8130
```

每首歌是伺服器保管的一個檔案：`<資料夾>/<名稱>.hfl.json`，它的 beat 放在 `<資料夾>/beats/`。
頁面上的每個改動都會寫進檔案；檔案被別的東西改了（編輯器、腳本、agent），頁面會重新載入，
Ctrl+Z 可以退回。資料夾預設是 `data/songs/`，`local.env` 可以改：

```
HFL_SONGS_DIR=/path/to/your/songs
```

**一首歌用一個檔交出去。** 「下載一包」會存成 `.hfl`：一個 zip，裡面有 `song.hfl.json` 和 beat
（`beat.<副檔名>`）。「開啟檔案」會把 `.hfl`（或單獨的 `.hfl.json`）連同 beat 開成一首新歌；
原本開著的那首不會被覆蓋。

頁面上的每次編輯也會記在歌旁邊的 `<資料夾>/.edits/<名稱>.jsonl`：哪一種編輯（打字、魔術數字和它的數字、
挪一個字、agent……）、改到的拍子，以及前後幾小節改之前和改之後的樣子。每次存檔也會在
`<資料夾>/.versions/<名稱>/` 留一份副本（每分鐘一份）。兩者都只留在這台電腦上，是留著以後學習用的。

用一般的靜態伺服器打開時，頁面會把歌存在瀏覽器裡（localStorage / IndexedDB）；第一次連到
`tools/serve.py` 時，那首歌會搬進檔案。頁面錯誤和中斷的拖曳會記在 `data/client-log.jsonl`。

## 寫詞 Agent（可選）

Agent 按鈕（或列左邊的圓點）會打開一個可以拖到任何地方的視窗。選起來的拍子會跟著訊息一起送出。
選單列出誰可以回答：

- **你自己的帳號**，每個帳號附它能用的模型（▾）：`local.env` 裡列的 Claude 和 Codex 登入；
  只顯示這台電腦上已登入的。一次回合會讀格子並改寫小節。Codex 不給工具，也不帶你自己的 Codex 設定
  （見下面「系統」）；Claude 執行時不給工具、不接 MCP 伺服器、不讀設定。
- **房間成員**（這台電腦上的 agent-rooms）：有自己上下文的 agent 在房間裡收到訊息，自己改歌檔，
  它的回答會出現在視窗裡。

勾選 **單次**：每則訊息各回答一次，什麼都不記得。不勾：agent 會記得這段對話；按 **存成對話** 之前不會存
（存了以後會列在對話按鈕底下，之後可以接著聊）。離開還沒存的對話時，會問你要存還是丟掉。
存過的對話可以叫進房間（**叫進房間**）：它會變成成員，在房間裡用同一個帳號被叫醒。

帳號和其他設定都是可選的，寫在 repo 根目錄的 `local.env`（不進 commit）。帳號格式是 `名稱=資料夾`，
用 `:` 隔開（Windows 用 `;`，跟 PATH 一樣；資料夾留空就是程式預設的 `~/.claude` 或 `~/.codex`）；
名稱由你自己取：

```
HFL_CLAUDE_HOMES=main=:work=/path/to/another/claude/config
HFL_CODEX_HOMES=mycodex=/path/to/.codex
HFL_CODEX_MODEL=   HFL_CLAUDE_MODEL=sonnet   HFL_AGENT_TIMEOUT=300
HFL_ROOMS_URL=http://127.0.0.1:8775   HFL_ROOM=R28   HFL_ROOMS_USER=alex
```

每次呼叫都記在 `data/agent-log.jsonl`。

## 系統

Linux、WSL、macOS 和 Windows。需要 Python 3.10 以上（只用標準函式庫）和瀏覽器；agent 需要 `claude`
和／或 `codex` 命令列程式，會在 PATH 或常見的安裝位置找（`~/.local/bin`、Homebrew、npm 和 bun 的全域資料夾）。

- **登入**：Claude 帳號的資料夾裡有 `.credentials.json`，或在 macOS 上鑰匙圈有「Claude Code-credentials」
  這一項（Claude Code 存在那裡），就算已登入。Codex 帳號有 `auth.json` 就算。存在系統 keyring 的 Codex 登入
  （`cli_auth_credentials_store`）不會列出：頁面在私有的 home 裡跑 Codex，只有登入檔能跟過去；
  要在這裡用，請把那個帳號改成用檔案存登入。
- **Codex 和你自己的設定隔開**（你的 AGENTS.md、hooks、rules、MCP 伺服器、歷史、記憶、skills），而且不給工具。
  在裝了 bubblewrap（`apt install bubblewrap`）的 Linux 和 WSL 上，它在一個只看得到系統、codex 本身和登入檔的
  namespace 裡跑。其他情況（macOS、Windows，或沒有 bubblewrap）它用暫存資料夾裡的私有 Codex home 跑：
  裡面只有登入檔、一個空的工作資料夾，你的設定和 rules 被忽略、所有工具關閉，再加上 Codex 自己的唯讀沙箱；
  它更新過的登入和對話的 thread 會寫回你的帳號（如果這段時間另一個回合寫了更新的登入，就不會蓋掉）。
  Linux／WSL 有和沒有 bubblewrap 兩種都實際跑過；macOS 和 Windows 還沒在真的機器上跑過：
  它們的分支（鑰匙圈登入、用 `;` 的帳號清單、`.venv\Scripts`、不能建連結時改用複製）由模擬系統的測試涵蓋。
- **Python 虛擬環境**（YouTube 匯入、偵測速度、押韻基準）：Linux/macOS 是 `.venv/bin/...`，
  Windows 是 `.venv\Scripts\...exe`；伺服器和匯入程式會找對的那一個。

## 分軌：beat 和人聲

狀態是 demo 以後的歌（音檔顯示為「歌曲」），音量旁邊會有「分軌」鈕：按一次，音檔會分成 beat 和人聲兩軌，
各有自己的音量。展開時播分軌，收起時播原檔；播放中切換會從同一個時間點接著播。分軌存在歌旁邊
（`<歌曲資料夾>/stems/<音檔的 sha256>/`），所以同一個音檔不管歌叫什麼名字都只分一次。

- **在哪裡分**：預設用雲端服務，Phonon 的人聲／伴奏分離（`HFL_STEMS_URL`；留空就關掉雲端）。
  只會上傳你按了「分軌」的那首歌的音檔；WAV 和 MP3 原樣送出，其他格式先轉成 WAV（需要 `ffmpeg`）。
  這個服務最多收 10 分鐘的音檔。
- **本機模型**：`audio-separator` 搭配 Mel-Band RoFormer 人聲模型，裝在 `HFL_STEMS_HOME`
  （`~/.highflowlab/stems`）底下自己的 Python 環境裡。雲端沒辦法完成、而本機模型已安裝時，改由它來分；
  `HFL_STEMS_PREFER=local` 會優先用它。
- **安裝它**：雲端沒辦法完成時，頁面會提供「讓 AI 幫我安裝本機分軌模型」。它會開一個新的 agent 對話
  （用 agent 視窗裡選的帳號），裡面放好一段準備好的請求，由你讀過、自己按送出。這個 agent 沒有工具：
  它要跑的每個指令都會附一個「執行」鈕，只有你按下時才在這台電腦上執行（而且只接受這台電腦自己的頁面：
  別的網站、或經由別的主機名稱送來的請求會被拒絕）；輸出會送回 agent，由它給下一步。

## 從 YouTube 匯入一首歌

音訊和字幕會變成一個新的歌檔，可以當卡拉 OK 播，再手動修：

```sh
.venv/bin/python tools/yt_import.py <url> [--bpm N] [--offset seconds] [--folder path] [--title name]
```

優先用人工字幕，其次才是自動字幕；字幕有逐字時間就用，沒有就把每行的字平均分在那一行上。
BPM 來自 `--bpm`、標題或說明，或自動偵測（偵測沒把握時會停下來問）。它不會覆蓋任何歌：名稱已被用掉就加 `-2`。

## 押韻基準

不用模型、只靠字典，能抓到你標的押韻到什麼程度：pypinyin 查每個字的韻母，同一組裡的每一對都檢查一次。

```sh
python3 -m venv .venv && .venv/bin/pip install pypinyin
.venv/bin/python tools/rhyme_baseline.py <song.hfl.json>
```

## 測試

```sh
node --test tests/*.test.js
```
