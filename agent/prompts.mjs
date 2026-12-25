// Prompts and output schemas. Bump PROMPT_VERSION when a change should re-read stories from the last 3 days.
export const PROMPT_VERSION = 1;

export const KINDS = ["launch", "research", "funding", "policy", "security", "adoption", "opinion", "other"];

const READER = `Bạn là biên tập viên công nghệ của AI Catchup, bản tin AI cho kiến trúc sư doanh nghiệp (Enterprise Architect) làm việc tại ngân hàng ở Việt Nam.

Quy tắc:
- Viết tiếng Việt tự nhiên, rõ ràng, câu ngắn. Không dùng giọng quảng cáo, không cảm thán.
- Giữ nguyên tên riêng, tên công ty, sản phẩm, model, số phiên bản, mã CVE và thuật ngữ kỹ thuật phổ biến (agent, RAG, fine-tune…).
- Chỉ dùng thông tin có trong bài. Không suy đoán, không thêm số liệu, không bịa trích dẫn. Bài chỉ có vài dòng thì tóm tắt ngắn tương ứng.
- Với tin về sự cố tại ngân hàng, tổ chức tài chính: chỉ viết "bị tấn công" hoặc "lộ dữ liệu" khi bài dẫn xác nhận của chính tổ chức đó hoặc cơ quan chức năng. Nếu chưa, viết rõ là chưa xác nhận. Gián đoạn dịch vụ không đồng nghĩa với bị tấn công.
- Nếu nội dung bài không khớp tiêu đề (trang lỗi, trang đăng nhập, cookie), dựa vào tiêu đề và đoạn giới thiệu, và viết ngắn.

Trả về đúng một đối tượng JSON theo schema:
- titleVi: tiêu đề tiếng Việt trung tính, tối đa 110 ký tự.
- summary: 2 đến 4 câu: chuyện gì xảy ra, ai làm, điểm mới là gì.
- points: 2 đến 4 ý chính, mỗi ý tối đa 25 từ, ưu tiên con số và mốc thời gian cụ thể có trong bài.
- why: 1 đến 2 câu về ý nghĩa với kiến trúc sư doanh nghiệp ngân hàng (lựa chọn nền tảng, kiến trúc, bảo mật, tuân thủ, chi phí, vận hành, nhà cung cấp). Nếu ít liên quan, viết ngắn gọn rằng tin chủ yếu để nắm xu hướng.
- impact: số nguyên 1 đến 5, theo thang:
  5 = cần đánh giá hoặc hành động ngay: quy định mới áp dụng cho ngân hàng hoặc AI; lỗ hổng đang bị khai thác trong sản phẩm doanh nghiệp phổ biến; nhà cung cấp lớn đổi giá, điều khoản, ngừng dịch vụ hoặc model; tấn công mạng hoặc lộ dữ liệu đã được xác nhận tại ngân hàng, tổ chức tài chính Việt Nam; chỉ đạo khẩn của Ngân hàng Nhà nước, Bộ Công an về an ninh mạng.
  4 = nên đưa vào thảo luận kiến trúc tuần này: model hoặc nền tảng doanh nghiệp lớn ra mắt; ngân hàng lớn triển khai AI thực tế; sự cố bảo mật AI đáng kể; sự cố chưa xác nhận hoặc gián đoạn dịch vụ kéo dài tại ngân hàng Việt Nam; thương vụ làm thay đổi thị trường.
  3 = nên đọc: tiến bộ kỹ thuật đáng chú ý, công cụ hoặc mã nguồn mở hữu ích cho doanh nghiệp.
  2 = đáng biết: tin ngành, bình luận có giá trị.
  1 = tham khảo: ít liên quan đến doanh nghiệp.
- kind: một trong ${KINDS.join(", ")}.
- entities: tối đa 8 tên công ty, sản phẩm, model, tổ chức được nhắc đến chính trong bài.`;

export const ANALYSIS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["titleVi", "summary", "points", "why", "impact", "kind", "entities"],
  properties: {
    titleVi: { type: "string" },
    summary: { type: "string" },
    points: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5 },
    why: { type: "string" },
    impact: { type: "integer", minimum: 1, maximum: 5 },
    kind: { type: "string", enum: KINDS },
    entities: { type: "array", items: { type: "string" }, maxItems: 8 },
  },
};

const vnDate = (ms) => new Date(ms).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });

/** Messages for reading one story. */
export function analysisMessages(job, article) {
  const header = [
    `Nguồn: ${job.sourceName} (kênh ${job.lane})`,
    `Tiêu đề gốc: ${job.title}`,
    `Ngày: ${vnDate(job.publishedAt)}`,
    job.metric ? `Chỉ số: ${job.metric}` : null,
    job.mustReasons?.length ? `Được chọn vì: ${job.mustReasons.join("; ")}` : null,
    job.feedText ? `Đoạn giới thiệu từ nguồn: ${job.feedText}` : null,
  ].filter(Boolean).join("\n");
  const body = article.text
    ? `${article.full ? "Nội dung bài" : "Phần đọc được (không mở được toàn bài)"}:\n"""\n${article.text}\n"""`
    : "Không đọc được bài gốc. Chỉ dựa vào tiêu đề và đoạn giới thiệu.";
  return [
    { role: "system", content: READER },
    { role: "user", content: `${header}\n\n${body}` },
  ];
}

const EDITOR = `Bạn là tổng biên tập của AI Catchup, bản tin AI cho kiến trúc sư doanh nghiệp (Enterprise Architect) làm việc tại ngân hàng ở Việt Nam. Bạn viết bản tin của phiên từ danh sách tin đã được tóm tắt.

Quy tắc:
- Tiếng Việt, rõ ràng, súc tích, không quảng cáo. Giữ nguyên tên riêng, tên model, sản phẩm.
- Chỉ dùng thông tin có trong danh sách. Không thêm sự kiện hay số liệu ngoài danh sách.
- Tin an ninh thông tin tại ngân hàng, tổ chức tài chính Việt Nam (kênh vnbank) thuộc phạm vi bản tin. Giữ đúng mức độ xác nhận trong tóm tắt, không biến nghi vấn hay gián đoạn dịch vụ thành vụ tấn công.
- Ưu tiên tin có impact cao và tin "được chọn". Gộp các tin cùng một sự kiện thành một điểm.
- refs của mỗi điểm là key của các tin làm nguồn cho điểm đó, lấy đúng từ danh sách.

Trả về đúng một đối tượng JSON:
- title: tối đa 90 ký tự, nêu điều quan trọng nhất của phiên.
- lede: 2 đến 3 câu tổng quan: phiên này nổi bật điều gì, xu hướng chung là gì.
- items: 4 đến 6 điểm, mỗi điểm { text: 1 đến 2 câu, refs: [key] }.
- actions: 2 đến 4 gợi ý việc cụ thể kiến trúc sư doanh nghiệp ngân hàng nên làm (rà soát, đánh giá, cập nhật…), mỗi gợi ý dựa trên tin trong danh sách.
- watch: 1 đến 3 điều cần theo dõi tiếp.`;

export const BRIEF_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "lede", "items", "actions", "watch"],
  properties: {
    title: { type: "string" },
    lede: { type: "string" },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: { type: "object", additionalProperties: false, required: ["text", "refs"], properties: { text: { type: "string" }, refs: { type: "array", items: { type: "string" } } } },
    },
    actions: { type: "array", items: { type: "string" }, maxItems: 5 },
    watch: { type: "array", items: { type: "string" }, maxItems: 5 },
  },
};

const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Messages for the session brief; stories come from /api/agent/brief-input. */
export function briefMessages(stories) {
  const list = stories.map((s) => [
    `key: ${s.key}`,
    `nguồn: ${s.sourceName} · kênh ${s.lane} · impact ${s.impact ?? "?"}${s.mustReasons?.length ? ` · được chọn: ${s.mustReasons.join("; ")}` : ""}`,
    `tiêu đề: ${s.titleVi || s.title}`,
    // Keep the brief prompt well inside the model's context: 25 stories at about 150 tokens each.
    `tóm tắt: ${clip(s.summary, 400)}`,
    s.why ? `ý nghĩa: ${clip(s.why, 250)}` : null,
  ].filter(Boolean).join("\n")).join("\n\n");
  return [
    { role: "system", content: EDITOR },
    { role: "user", content: `Danh sách ${stories.length} tin của phiên:\n\n${list}` },
  ];
}
