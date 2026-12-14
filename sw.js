// 앱 설치(안드로이드 '설치') 조건용 서비스 워커. 파일을 저장(캐시)하지 않음 → 항상 최신 파일 사용.
// 인터넷이 끊겼을 때만 안내 화면을 보여 줌 (아이콘은 인터넷 없이도 보이게 그림으로 직접 넣음).
const ICON = '<svg width="88" height="88" viewBox="0 0 100 100" style="border-radius:24px;box-shadow:0 10px 30px rgba(46,90,20,.25)">'
  + '<rect width="100" height="100" fill="#4E8B1F"/>'
  + '<polyline points="27,53 44,69 73,36" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>'
  + '<path d="M74 13.5 76.2 19.8 82.5 22 76.2 24.2 74 30.5 71.8 24.2 65.5 22 71.8 19.8Z" fill="#fff"/></svg>';
const OFFLINE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>올영 클린노트</title>'
  + '<body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,\'Apple SD Gothic Neo\',\'Malgun Gothic\',sans-serif;background:#E3F2C1;color:#1f2e12;text-align:center;padding:20px;box-sizing:border-box">'
  + '<div style="display:grid;justify-items:center;gap:10px">' + ICON
  + '<b style="font-size:20px;margin-top:6px">올영 클린노트</b>'
  + '<div style="background:#fff;border-radius:24px;padding:22px 24px;margin-top:14px;max-width:300px">'
  + '<b style="font-size:17px">인터넷에 연결되어 있지 않아요</b>'
  + '<p style="margin:8px 0 16px;font-size:14px;opacity:.75">와이파이나 데이터를 확인한 뒤<br>다시 시도해 주세요.</p>'
  + '<button onclick="location.reload()" style="border:0;border-radius:999px;padding:12px 28px;background:#4E8B1F;color:#fff;font-size:16px;font-weight:700">다시 시도</button>'
  + '</div></div></body>';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(
    fetch(e.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })),
  );
});
