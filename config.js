// =====================================================================
//  설정 파일 - Supabase 접속 정보 (anon 키는 공개돼도 되는 키. service_role 키는 절대 넣지 말 것)
// =====================================================================
window.CONFIG = {
  // 2026-12-11 생성 (ap-northeast-2 서울)
  SUPABASE_URL: 'https://gxadzvoakyegtphvbyoy.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd4YWR6dm9ha3llZ3RwaHZieW95Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5NjQ3NzcsImV4cCI6MjExMjU0MDc3N30.PPMWXzdpbDhHsNkCRCeJqOHmE4BT3Y9S3QyHe05IriU',

  // 로그인 시 아이디 뒤에 자동으로 붙는 내부용 도메인 (실제 메일 주소 아님, 화면에 보이지 않음)
  EMAIL_DOMAIN: 'cleannote.local',

  APP_NAME: '올영 클린노트',
};
