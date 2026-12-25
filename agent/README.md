# AI Catchup reader (LLM Labs)

Agent chạy trên Mac Studio M5, cạnh LM Studio. Agent đọc bài gốc của từng tin, nhờ model nội bộ viết bản đọc tiếng Việt rồi gửi kết quả về catchup.xai.io.vn.

```
Mac Studio M5                                     Cloudflare (gói Free)
┌───────────────────────────────┐                 ┌──────────────────────────────┐
│ launchd, 15 phút một lần      │  GET jobs       │ Worker ai-catchup            │
│ catchup-agent.mjs ────────────┼───────────────▶ │  /api/agent/* (AGENT_TOKEN)  │
│   │ tải bài gốc (Internet)    │  POST results   │  D1: item_ai, briefs         │
│   ▼                           │  POST brief     │  Workflow: dựng lại trang    │
│ LM Studio :1235 (qwen4-35b)   │  POST publish   │                              │
└───────────────────────────────┘ ──────────────▶ └──────────────────────────────┘
```

Worker không gọi model và không phải chờ model. Khi M5 tắt, trang vẫn đầy đủ: hiện những gì đã đọc, phần chưa đọc hiển thị như trước.

## Mỗi lượt chạy

1. Kiểm tra LM Studio (`/api/v0/models`). Model `LLM_MODEL` (mặc định `qwen4-35b`, model thường trực trên M5; khớp theo một phần tên, không phân biệt hoa thường, xem bằng `lms ps`) nếu chưa được nạp thì chỉ khi có tin chờ hoặc đến lượt viết bản tin, agent mới gửi một yêu cầu nhỏ để LM Studio tự nạp (cần bật JIT loading). Việc gỡ model do LM Studio tự quyết theo thời gian rảnh. Đặt `REQUIRE_LOADED=true` nếu muốn agent chỉ chạy khi model đã nạp sẵn.
2. Lấy tối đa `MAX_ITEMS_PER_RUN` tin chưa đọc trong 3 ngày gần nhất. Tin "Không nên bỏ lỡ" được xử lý trước.
3. Đọc từng tin, **tuần tự từng tin một**:
   - Tải bài gốc. Với GitHub thì đọc README hoặc release notes, Hugging Face đọc model card, arXiv và HF Papers đọc abstract.
   - Gọi model, nhận về JSON gồm: tiêu đề tiếng Việt, tóm tắt, ý chính, ý nghĩa với EA ngân hàng, mức tác động 1–5, loại tin, các bên được nhắc đến.
   - Trang chặn bot (403) hoặc trang dạng app thì agent tóm tắt từ đoạn giới thiệu của nguồn, và trang ghi rõ điều đó.
4. Sau mỗi 5 tin, gửi kết quả về Worker.
5. Khi mọi tin "Không nên bỏ lỡ" của phiên đã được đọc, agent viết **bản tin của phiên**: tiêu đề, đoạn mở đầu, 4–6 điểm kèm link nguồn, gợi ý việc cho EA, điều cần theo dõi.
6. Gửi `publish`. Worker chạy Workflow dựng lại trang. Edge cache 10 phút nên trang cập nhật chậm nhất khoảng 10 phút sau đó.

Một lượt dừng khi đủ `MAX_ITEMS_PER_RUN` tin hoặc hết `MAX_RUN_MINUTES` phút. Mỗi tin chỉ đọc lại khi tăng `PROMPT_VERSION`; tin lỗi được thử lại tối đa 3 lần, mỗi lần cách nhau ít nhất 2 giờ.

## Cài trên M5

Cần Node.js 20 trở lên. Agent không dùng thư viện ngoài, không cần `npm install`.

```bash
# 1. Lấy thư mục agent/ (clone repo hoặc chép thư mục)
cd AI-Catchup/agent
cp agent.env.example agent.env       # điền AGENT_TOKEN (cùng giá trị với secret của Worker)

# 2. Chạy thử, không ghi gì lên trang: đọc 3 tin, in kết quả để xem chất lượng
node catchup-agent.mjs --dry-run --limit 3

# 3. Cài chạy định kỳ (launchd, 15 phút một lần, ưu tiên thấp)
./install.sh
tail -f ~/Library/Logs/dxa-catchup-agent.log

# Gỡ
./install.sh uninstall
```

Tuỳ chọn khi chạy tay: `--dry-run` (không gửi gì), `--limit N`, `--no-brief`.

### Đọc toàn bộ lần đầu (backfill)

Lịch chạy định kỳ chỉ đọc tin của 3 ngày gần nhất. Lần đầu, chạy tay một lần để đọc mọi tin của 14 ngày mà trang đang hiển thị:

```bash
node catchup-agent.mjs --backfill               # chạy đến khi hết tin
node catchup-agent.mjs --backfill --minutes 120 # hoặc giới hạn thời gian, lần sau chạy tiếp
```

- Đọc theo thứ tự quan trọng: tin "Không nên bỏ lỡ" trước, sau đó theo điểm.
- Lấy từng lô 50 tin. Sau mỗi lô, trang được cập nhật (chậm thêm tối đa 10 phút do edge cache).
- Dừng được bất cứ lúc nào bằng Ctrl-C, mất tối đa 5 kết quả. Chạy lại sẽ tiếp từ chỗ dừng.
- Trong lúc backfill, lịch launchd tự bỏ qua lượt của nó nhờ khoá chung `.run.lock`, nên M5 không bị gọi hai luồng cùng lúc.
- Mỗi tin mất khoảng 10–30 giây tuỳ tốc độ model. Thời gian thực tế xem ở trường `ms` của các dòng `analysed` trong log.

## Phía Worker (một lần)

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # tạo token
pnpm exec wrangler secret put AGENT_TOKEN
pnpm run deploy     # gồm migration 0005_ai.sql
```

Trạng thái agent nằm ở `agent` trong `/api/snapshot.json`: lần cuối liên lạc, model, số tin đọc trong 24 giờ, số tin đang chờ. Trang không hiển thị phần này.
