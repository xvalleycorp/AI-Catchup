# AI Catchup

Toàn cảnh AI trên một trang: tin từ các lab, repo đang lên, model mới, paper và thảo luận cộng đồng. Việc chọn lọc tin làm hoàn toàn bằng rule. Việc đọc, tóm tắt tiếng Việt, đánh giá tác động và viết bản tin do model chạy tại chỗ trên LLM Labs (Mac Studio M5) đảm nhận, qua [agent](agent/README.md).

**Xem tại: [catchup.xai.io.vn](https://catchup.xai.io.vn)**

## Trang hiển thị gì

| Khu vực | Nội dung |
| --- | --- |
| Bản tin | Tiêu đề, đoạn mở đầu, 4–6 điểm chính kèm link, gợi ý việc cho EA ngân hàng và điều cần theo dõi. Do AI viết mỗi phiên |
| Không nên bỏ lỡ | Tối đa 10 mục đạt ngưỡng quan trọng, kèm lý do chọn, tóm tắt tiếng Việt và mức tác động |
| Xu hướng | Số mục theo chủ đề trong 7 ngày, các model được nhiều nguồn nhắc đến. Bấm chủ đề để lọc cả trang |
| 6 cột theo kênh | Lab, GitHub, Model, Paper, Cộng đồng, Báo chí và phân tích |
| AI trong các ngành | So sánh 9 ngành, đào sâu ngân hàng theo hướng ứng dụng và tên ngân hàng |
| Bảo mật | An ninh thông tin tại ngân hàng, tổ chức tài chính Việt Nam (tấn công, lộ dữ liệu, gián đoạn dịch vụ, giả mạo, chỉ đạo của NHNN) từ 13 báo trong nước, tin bảo mật liên quan AI (AI bị dùng để tấn công, tấn công nhắm vào hệ thống AI), lỗ hổng đang bị khai thác thực tế (CISA KEV), sự cố và lỗ hổng lớn khác, lỗ hổng (GitHub Advisory) của khoảng 40 thư viện AI phổ biến |
| Vòng đời model | Lịch ngừng hỗ trợ model của OpenAI, Anthropic, Google Gemini |
| Bản phát hành công cụ | Bản ổn định mới nhất của Claude Code, Codex CLI, Ollama, llama.cpp… |
| Dòng thời gian | Xu hướng theo chủ đề và công ty, tích lũy từ ngày đầu thu thập |

Tin đã được AI đọc có nút **tóm tắt**: tiêu đề tiếng Việt, tóm tắt, ý chính, vì sao quan trọng với ngân hàng, các bên được nhắc đến. Mức tác động (Tham khảo → Cần hành động) hiện bằng chữ. Trang luôn ghi rõ phần nào do AI viết.

Trình duyệt nhớ lần ghé trước và chấm đỏ các mục mới kể từ đó.

Có hai giao diện, chuyển bằng nút trên thanh đầu trang (trình duyệt ghi nhớ lựa chọn):

- **Terminal** (mặc định): toàn màn hình, không cuộn trang, gồm các khung [1] Không nên bỏ lỡ, [2] Tổng quan, [3] Ngân hàng & các ngành, [4] Tất cả tin, [5] Bảo mật, [6] Vòng đời model. Phím 1–6 chọn khung, `/` mở dòng lệnh (tên lệnh tiếng Anh, Tab gợi ý, ↑ ↓ gọi lại): `find <từ khóa>` (toàn trang), `industry`, `topic`, `company`, `source`, `bank` (bỏ trống tham số để xem danh sách), `model <tên>`, `retire [ngày]`, `vuln [mức|exploited|từ khóa]`, `threat [ai|từ khóa]`, `kev [ai|hãng]`, `must`, `brief`, `impact [1-5]`, `read <từ khóa>`, `new`, `lane <nhóm>`, `day <dd/mm>`, `range 1|3|7|14`, `clear`, `go 1-6`, `theme pro|terminal`, `help`.
- **Professional**: trang cuộn, phong cách báo cáo phân tích, có chế độ sáng và tối.

Bấm vào bất kỳ cột, thanh hoặc ô nào trên biểu đồ để mở danh sách tin tạo nên con số đó.

## Nguồn dữ liệu

64 nguồn, khai báo trong [`src/sources.ts`](src/sources.ts):

- **Lab:** OpenAI, Anthropic (News, Engineering), Google DeepMind, Google AI, Meta AI, Mistral, Hugging Face, NVIDIA, Microsoft Research
- **GitHub:** Trending (tất cả, Python, TypeScript, theo tuần), repo mới nổi qua Search API
- **Model:** Hugging Face Trending, model mới trên OpenRouter
- **Paper:** Hugging Face Daily Papers
- **Cộng đồng:** Hacker News, r/LocalLLaMA, r/MachineLearning, Lobsters
- **Phân tích:** Latent Space / AINews, Simon Willison, Interconnects, Import AI, Ahead of AI
- **Báo chí:** TechCrunch, The Verge, The Decoder, MIT Technology Review
- **Ngân hàng và tài chính:** Finextra, Banking Dive, PYMNTS, BIS, FSB
- **Các ngành khác:** Healthcare Dive, Higher Ed Dive, EdSurge, Retail Dive, Manufacturing Dive, Utility Dive, Supply Chain Dive, Artificial Lawyer
- **Bảo mật:** The Hacker News, SecurityWeek, Dark Reading, The Record, Krebs on Security, Microsoft Security, Unit 42, Cisco Talos, Project Zero, OWASP GenAI, Embrace The Red; CISA KEV (bản mirror chính thức của CISA trên GitHub); GitHub Advisory cho thư viện AI
- **Bản phát hành:** 8 dự án theo dõi qua GitHub Releases

## Cách hoạt động

```
Cron 08:00 và 16:00 (giờ Việt Nam)
  └─ Workflow CatchupRun
       ├─ mỗi nguồn một step: tải → phân tích → áp rule → ghi D1
       └─ step cuối: dựng snapshot của trang
Agent trên M5 (15 phút/lần) → /api/agent/* → D1 item_ai, briefs → Workflow chỉ dựng lại snapshot
Người xem → Worker → snapshot → HTML (cache 10 phút ở edge)
```

Worker không gọi model. Agent trên M5 kéo việc về, tự đọc bài và gửi kết quả lên, nên Worker vẫn chạy trong gói Free, và trang vẫn đầy đủ khi M5 tắt. Chi tiết ở [agent/README.md](agent/README.md).

Mỗi nguồn chạy trong một step riêng của [Cloudflare Workflows](https://developers.cloudflare.com/workflows/), nên có ngân sách CPU riêng, tự retry, và một nguồn lỗi không ảnh hưởng các nguồn khác. Toàn bộ chạy được trên gói Workers Free.

## Rule

Mọi rule nằm trong [`src/rules.ts`](src/rules.ts):

1. **Liên quan:** nguồn tổng hợp (HN, GitHub Trending…) phải khớp từ khóa AI mới được giữ.
2. **Chủ đề:** mỗi mục được gắn chủ đề bằng regex.
3. **Điểm:** độ tin cậy của nguồn + tín hiệu (sao, điểm, upvote, theo thang log) + từ khóa phát hành − từ khóa nhiễu, rồi giảm dần theo thời gian.
4. **Không nên bỏ lỡ:** ưu tiên những gì một Enterprise Architect trong ngân hàng cần hành động: quy định và giám sát, rủi ro bảo mật, thương vụ lớn, thay đổi nền tảng doanh nghiệp của nhà cung cấp, ngân hàng triển khai AI. Các lý do này được cộng điểm để xếp trên độ phổ biến. Ngoài ra một mục cũng được chọn khi:
   - Lab công bố model hoặc sản phẩm mới
   - HN từ 300 điểm, Lobsters từ 40 điểm
   - Repo tăng từ 2.000 sao/ngày hoặc 12.000 sao/tuần
   - Model mở mới từ lab lớn (HF trending từ 300), hoặc model mới của lab lớn trên OpenRouter
   - Từ 3 nguồn cùng nhắc một model có phiên bản

   Mỗi kênh có giới hạn số mục (`MUST_LANE_CAP`) để không kênh nào chiếm hết danh sách.
5. **Gộp tin:** cùng một URL từ nhiều nguồn được gộp thành một mục; tin bảo mật cùng một mã CVE cũng được gộp.
6. **Tin bảo mật** (`classifyThreat`): chỉ giữ tin liên quan AI hoặc sự cố lớn (đang bị khai thác, nghiêm trọng, chuỗi cung ứng, rò rỉ/ransomware); gắn nhãn theo tiêu đề. Tin không liên quan AI chỉ nằm ở khung Bảo mật, không tính vào thống kê chủ đề, công ty, ngành. "Không nên bỏ lỡ" nhận tối đa 2 tin tấn công dùng AI hoặc hệ thống AI bị tấn công thật, và 1 lỗ hổng KEV ở sản phẩm AI.

## Phát triển

Cần Node.js 22 trở lên và tài khoản Cloudflare.

```bash
pnpm install
pnpm run db:local
pnpm run dev                                     # http://localhost:8787
curl "localhost:8787/__scheduled?cron=0+0+*+*+*" # chạy một lần quét
pnpm run check && pnpm test
```

Lần quét local có thể mất vài phút nếu có nguồn phải retry.

## Triển khai

```bash
pnpm exec wrangler login
pnpm exec wrangler d1 create ai-catchup   # lần đầu; dán database_id vào wrangler.jsonc
pnpm run deploy
pnpm exec wrangler workflows trigger ai-catchup-run   # quét ngay, không chờ cron
```

Có thể đặt `GITHUB_TOKEN` (không cần scope nào) nếu Search API bị giới hạn:

```bash
pnpm exec wrangler secret put GITHUB_TOKEN
```

Đổi tên miền trong `routes` của [`wrangler.jsonc`](wrangler.jsonc), đổi lịch quét trong `triggers.crons`.

## Thêm nguồn

Thêm một dòng vào [`src/sources.ts`](src/sources.ts). Nguồn có RSS hoặc Atom không cần viết thêm code. Nguồn khác cần thêm một parser trong [`src/parsers.ts`](src/parsers.ts).

## Lịch sử

Dữ liệu không bị xóa. `items` giữ mọi tin, `signal_history` ghi giá trị sao, điểm và trending theo từng ngày. Bảng này không thể dựng lại về sau, nên nó bắt đầu ghi ngay từ khi triển khai.

## Phân tích bằng model nội bộ

- Mỗi URL được đọc một lần (`item_ai`, khoá theo `url_key`), dùng chung cho mọi nguồn cùng dẫn URL đó.
- Mức tác động 4 cộng 6 điểm, mức 5 cộng 12 điểm vào thứ hạng. Riêng mức 5 thêm lý do "Tác động cao với ngân hàng", nên tin có thể vào "Không nên bỏ lỡ" (vẫn theo giới hạn mỗi kênh, và không áp dụng cho tin bảo mật ngoài AI).
- Chữ do model viết được làm sạch ở Worker: chỉ nhận chuỗi, giới hạn độ dài, bỏ ký tự điều khiển và khối `<think>`, escape khi hiển thị.
- API cho agent (`/api/agent/*`) cần secret `AGENT_TOKEN`; xem [agent/README.md](agent/README.md).

## API

- `GET /api/snapshot.json`: dữ liệu của trang, gồm cả tình trạng từng nguồn (`health`) để theo dõi vận hành. Trang không hiển thị và không link tới phần này.
- `GET /api/history.json`: số liệu theo ngày cho dòng thời gian.
