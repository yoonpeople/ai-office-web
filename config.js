/* ==========================================================================
   AI 비서실 웹 대시보드 설정 (공개 저장소 · GitHub Pages)
   --------------------------------------------------------------------------
   여기에는 **공개돼도 되는 값만** 둡니다.
     · GOOGLE_CLIENT_ID : Google Cloud → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)
                          승인된 JavaScript 원본에 https://<아이디>.github.io 를 추가해야 동작합니다.
     · RELAY_BASE_URL   : Render에 배포한 ai-office-relay 주소 (끝에 / 없이)

   ⚠️ RELAY_SHARED_KEY / SESSION_SECRET 같은 비밀값은 **절대 여기에 넣지 마세요.**
      이 파일은 공개 인터넷에 그대로 노출됩니다. 비밀값은 Render 환경변수에만 둡니다.
   ========================================================================== */
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "259645721547-hb5qc13ecvma532ud7r97ds8qdtuh1mg.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay-9dyo.onrender.com",
};
