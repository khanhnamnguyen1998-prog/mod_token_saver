# Hướng dẫn sử dụng token-saver

> Hay quên thì chỉ cần nhớ 1 lệnh: **`/token-saver`**. Nó cho biết mod đang ở chế độ nào và liệt kê các lệnh còn lại.

---

## 1. Cài đặt (làm 1 lần cho mỗi máy)

**Bước 1. Đăng nhập GitHub.** Chỉ cần khi repo để riêng tư; repo công khai thì bỏ qua bước này:

```bash
gh auth login
gh auth setup-git
```

**Bước 2. Cài mod.** Trong Claude Code, gõ:

```
/plugin install token-saver --marketplace khanhnamnguyen1998-prog/mod_token_saver
```

- Khi hỏi `Add marketplace?`, gõ `y`.
- Chọn scope **user** để mod chạy ở **mọi dự án**.

**Bước 3. Kiểm tra.** Gõ `/token-saver`. Thấy bảng thống kê là mod đã chạy.

---

## 2. Mỗi lần mở Claude Code: checklist 10 giây

- [ ] `/model`: chọn **Opus** nếu làm việc khó hoặc dài. Mod sẽ giao phần đọc tài liệu cho Haiku và phần code cho Sonnet.
- [ ] Phiên chính dùng **Sonnet hoặc Haiku**? Gõ `/token-saver route off`. Giao việc cho model ngang hoặc mạnh hơn chính mình thì không tiết kiệm được.
- [ ] Làm xong một việc, chuyển sang việc khác không liên quan? Gõ **`/clear`**.

---

## 3. Mặc định sau khi cài

| Tính năng | Mặc định | Tắt được không? |
|---|---|---|
| Dọn output Bash (mã màu, thanh tiến trình, dòng lặp) | Luôn bật | Không cần tắt vì không mất thông tin |
| Cắt output dài (giữ 40 dòng đầu + 60 dòng cuối + dòng error ở giữa kèm 2 dòng ngữ cảnh, ưu tiên error trước warning, tối đa ~10k ký tự; **bản đầy đủ lưu ra file**) | Bật | `/token-saver safe` |
| Chặn đọc nguyên lockfile, `node_modules/`, `dist/`, `*.min.js`… (file `.log`, `.txt`, `.xml` thì **không bao giờ chặn**, để Claude đọc log khi debug; ảnh và PDF cũng không bao giờ chặn) | Luôn bật | Không. Đọc theo dòng (offset/limit) hoặc Grep vẫn được |
| Chia việc: Haiku đọc tài liệu dài (khoảng >150 dòng), Sonnet code và test, Opus đánh giá. File ngắn Opus tự đọc vì rẻ hơn. Sonnet kẹt 3 vòng sửa→test mà số test fail không giảm thì dừng và báo về; không được xoá/skip/nới test cho qua. Opus tự chạy lại test, kiểm file test bị sửa, gợi ý cho Sonnet 1 lần, vẫn fail thì Opus tự sửa | Bật | `/token-saver route off` |
| Nhắc Claude trả lời ngắn gọn | Luôn bật | Không |

Lựa chọn của bạn **được nhớ qua các phiên**: tắt một lần là tắt luôn, cho tới khi bạn bật lại.

**Code mode** (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`): output Bash **không được dọn hay cắt**, `/token-saver safe`/`normal` không có tác dụng, và luật graph-trước chỉ thấy tool Grep/Glob, không thấy lệnh `grep` trong Bash.

---

## 4. Bảng lệnh

| Gõ | Khi nào dùng |
|---|---|
| `/token-saver` | Xem chế độ hiện tại và số token đã tiết kiệm |
| `/token-saver safe` | Claude hay phải chạy lại lệnh để xem phần output bị cắt, hoặc bạn cần output đầy đủ |
| `/token-saver normal` | Quay về chế độ tiết kiệm (mặc định) |
| `/token-saver route off` | Phiên chính không phải Opus, hoặc cần chất lượng cao nhất cho việc quan trọng |
| `/token-saver route on` | Bật lại việc chia cho Haiku/Sonnet |
| `/token-saver graph off` | Tắt luật "graphify query trước lần Grep/Glob đầu phiên" (chỉ áp dụng khi project có graph từ 200 node) |
| `/token-saver graph on` | Bật lại luật đó (mặc định bật) |

---

## 5. Giao việc sao cho rẻ mà vẫn chính xác

- **Nói rõ cần gì từ tài liệu.** Viết *"Đọc `docs/` để biết cách xác thực và giới hạn API, rồi thêm tính năng X"*, đừng chỉ viết *"đọc docs rồi làm X"*. Haiku sẽ trích đúng chỗ, kèm `file:dòng` để Opus kiểm tra lại.
- **Kèm đường dẫn file, tên hàm, thông báo lỗi** ngay trong câu đầu tiên.
- **Muốn chắc chắn dùng agent nào thì gọi tên:** *"dùng agent reader tóm tắt file này"*, *"giao cho agent coder sửa và chạy test"*.
- **Sửa lỗi ở project có graphify:** dán kèm **stack trace, log hoặc thông báo lỗi**. Graph tìm theo tên trong code (hàm, file, chuỗi lỗi) chứ không hiểu câu mô tả, nên có tên thật thì Claude đi thẳng tới đúng chỗ thay vì quét cả project.

---

## 6. Thói quen tiết kiệm nhất (không cần mod)

1. **`/clear`** khi đổi sang việc khác. Đây là cách tiết kiệm nhiều nhất.
2. **Không đổi model giữa phiên**, vì đổi model làm mất prompt cache.
3. **Tắt MCP server không dùng** bằng `/mcp`. Mô tả tool của chúng bị gửi kèm ở mọi lượt.
4. **`CLAUDE.md` ngắn**, chỉ ghi lệnh build/test và quy ước riêng.
5. Việc dài chưa xong thì dùng **`/compact`** để nén lịch sử.

---

## 7. Cập nhật, tạm tắt, gỡ

| Việc | Lệnh |
|---|---|
| Cập nhật bản mới | `/plugin update token-saver` |
| Tạm tắt mod | `/plugin`, chọn `token-saver`, rồi **Disable** |
| Bật lại | `/plugin`, chọn `token-saver`, rồi **Enable** |
| Gỡ hẳn | `/plugin uninstall token-saver` |

---

## 8. Gặp lỗi?

| Hiện tượng | Cách xử lý |
|---|---|
| Cài báo `Marketplace file not found` hoặc lỗi quyền | Chạy lại `gh auth login` rồi `gh auth setup-git` |
| Gõ `/token-saver` không thấy gì | Gõ `/plugin` xem mod có đang **Enabled** không, rồi mở phiên mới |
| Claude nói không đọc được file `package-lock.json`… | Mod chặn có chủ ý. Bảo Claude dùng Grep, hoặc đọc theo dòng |
| Output bị cắt mà cần xem phần giữa | Bảo Claude Grep file log mà dòng `[token-saver: … full output in …]` chỉ tới, hoặc gõ `/token-saver safe` |
| Thấy câu trả lời thiếu chi tiết | Gõ `/token-saver route off` cho việc đó |
