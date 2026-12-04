# Operasi VPS dari Telegram

Pasang dari host VPS dengan `sudo bash deploy/hermes/ops/setup.sh` setelah container
`hermes-vikey` aktif. Plugin mendaftarkan perintah Telegram dengan kebijakan
`busy_policy="dispatch"` agar perintah VPS tetap diproses saat model sibuk.
Plugin meneruskan perintah yang dikenal ke service host melalui socket Unix.
Service host menerima daftar operasi tetap. Host mencatat perintah dan hasilnya di
`journalctl -u hermes-ops`.

- `/vps_help` menampilkan daftar perintah.
- `/vps_status`, `/vps_health`, `/vps_deploy`, `/vps_disk`, dan `/vps_network`
  membaca data VPS, container, dan domain Bilcode.
- `/vps_logs_bilcode`, `/vps_logs_catat`, `/vps_logs_gowa`, `/vps_logs_bid`,
  dan `/vps_logs_telegram` menghitung kategori error pada log satu jam terakhir.
- `/vps_cleanup`, `/vps_backup`, dan `/vps_restart_{bilcode,catat,gowa,bid}`
  membuat preview. Jalankan perintah `/vps_confirm_…` yang dikembalikan dalam
  lima menit. Preview hanya berlaku sekali dan target divalidasi ulang.
- `/vps_backups` menampilkan arsip lokal konfigurasi Compose Bilcode.
- `/vps_github` menampilkan tautan workflow untuk deploy atau rollback dari
  repo. Deployment sukses berikutnya menulis timestamp, commit, image digest,
  dan tautan run pada manifest yang dibaca `/vps_deploy`.
- `/vps_alert_on` mengaktifkan peringatan disk dan kesehatan layanan.
  `/vps_alert_off` mematikannya. Timer mengecek setiap lima menit dan memakai dua
  pembacaan berturut-turut untuk menekan alarm sementara.

Akses langsung Docker dan eksekusi shell bebas dari chat Telegram tidak
digunakan. Pengiriman perintah terbatas pada akun Telegram terdaftar.
Arsip backup mencakup konfigurasi deployment, bukan data database.

## WhatsApp lewat Telegram

Di chat pribadi Hermes, gunakan prompt seperti `Kirim WhatsApp ke nomorku:
Backend sudah online.` Untuk tujuan lain, tulis nomor WhatsApp lengkap.
Telegram menampilkan nomor dan teks yang akan dikirim dengan tombol **Kirim**
dan **Batal**. Hanya satu draf dapat aktif selama maksimal lima menit.
Tombol hanya berlaku sekali dan hanya untuk operator di chat tersebut.

Plugin meminta service host meneruskan pesan ke GOWA di loopback setelah
konfirmasi. Service membaca Basic Auth dari container GOWA dan memakai
device `personal`. Log operasi tidak menyimpan nomor tujuan atau isi pesan.
Saat status pengiriman tidak pasti, periksa WhatsApp sebelum membuat draf baru.
