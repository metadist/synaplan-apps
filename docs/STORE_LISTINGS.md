# Store Listings — Metadata & Copy (Epic 10.4)

> Copy for **Google Play** in the four launch locales **en / de / es / tr**, and the rules both
> stores share. The **App Store** texts live as files, see "Apple App Store" below. Screenshots, the age
> rating questionnaire, and final URLs are **device/account-gated** (👤 below).

## Store-safety rules applied here

- **No third-party trademarks** in the app name, subtitle, or keywords (e.g. no "ChatGPT",
  "Claude", "Gemini", "GPT" as keywords — Apple/Google reject competitor/owned marks). We say
  "leading AI models" generically. The provider names may appear in the long description as a
  factual feature statement only.
- **No anti-steering violations:** the listing does not advertise cheaper web prices or link to
  a web checkout for the subscription (Epic 5/9). Pricing is shown via the store products.
- **Honest minimum-functionality framing** (Guideline 4.2): copy leads with the native value
  (chat, your documents, voice, images, offline-aware), not "a website in an app".
- Self-hosters re-brand the listing for their own store account; this file is the **Synaplan
  SaaS** default that the `web.synaplan.com` build ships against.

## Field length limits (count before submitting)

| Field | App Store | Google Play |
|-------|-----------|-------------|
| App name / title | ≤ 30 | ≤ 30 |
| Subtitle (iOS) / Short description (Play) | ≤ 30 | ≤ 80 |
| Promotional text (iOS, updatable w/o review) | ≤ 170 | — |
| Keywords (iOS, comma-separated) | ≤ 100 | — (Play has no keyword field) |
| Description / Full description | ≤ 4000 | ≤ 4000 |
| What's New / release notes | ≤ 4000 | ≤ 500 |

## Shared decisions (👤 confirm before submission)

- **Primary category:** Productivity. **Secondary (iOS):** Utilities or Business.
- **Age rating:** 👤 An AI chat app with open user input typically lands at **iOS 17+ /
  Play "Teen"** unless content is moderated — confirm via each store's questionnaire. Do not
  guess; the rating must match actual behavior.
- **URLs** (default to the Epic 4 branding / Epic 9 legal links; self-hosters override):
  - Marketing/website: `https://www.synaplan.com`
  - Support: 👤 `https://www.synaplan.com/support` or a support email — confirm.
  - Privacy Policy: 👤 confirm canonical URL (Epic 9.3).
  - Terms of Use (Play "Terms"/iOS EULA): 👤 confirm.
- **Account-deletion URL** (Google requires it in the listing): the public deletion page from
  Epic 9.1 — 👤 confirm final URL.

## CarPlay additions (store build with CarPlay — 👤 apply once Apple grants the entitlement)

Do not publish this copy before the entitlement is granted and a device build has passed the
CarPlay journey in [`CARPLAY.md`](CARPLAY.md). Add the bullet under "WHY SYNAPLAN" (iOS only;
Google Play has no CarPlay) and use the release note as "What's New".

| Locale | Description bullet | What's New |
|--------|--------------------|------------|
| en | `• CarPlay: talk to Synaplan hands-free in the car — start a new conversation or continue a recent chat. Answers are spoken.` | `Synaplan in CarPlay: hands-free voice conversations in the car. Your conversations appear in your chat history.` |
| de | `• CarPlay: Sprich im Auto freihändig mit Synaplan – starte ein neues Gespräch oder setze einen Chat fort. Antworten werden vorgelesen.` | `Synaplan in CarPlay: freihändige Sprachgespräche im Auto. Deine Gespräche stehen danach in deinem Chatverlauf.` |
| es | `• CarPlay: habla con Synaplan en el coche sin usar las manos: inicia una conversación nueva o continúa un chat reciente. Las respuestas se leen en voz alta.` | `Synaplan en CarPlay: conversaciones por voz en el coche sin usar las manos. Tus conversaciones aparecen en tu historial de chats.` |
| tr | `• CarPlay: Arabada Synaplan ile eller serbest konuşun – yeni bir konuşma başlatın veya son sohbetlerden birine devam edin. Yanıtlar sesli okunur.` | `CarPlay'de Synaplan: arabada eller serbest sesli konuşmalar. Konuşmalarınız sohbet geçmişinizde görünür.` |

Add `carplay` to the iOS keywords only if the 100-character budget allows it.

**App Review notes (CarPlay):** voice-based conversational app. Sign in on the iPhone with the
demo account once, then open Synaplan on the CarPlay display. The list shows chat titles only;
answers are spoken and never displayed. The microphone is active only while the voice screen is
shown. Speech is recognized on the iPhone; if that is not possible, the recording is sent to the
user's Synaplan server for transcription and deleted afterwards. The Face ID app lock does not
apply in CarPlay.

**Privacy labels:** "Audio Data" is collected for dictation, the server speech-to-text
fallback, and live conversations. Confirm the App Privacy and Play Data safety answers declare
audio linked to the user, for app functionality, and shared with the AI provider of that chat
(OpenAI, Google, or xAI) before submission. Synaplan does not keep the recording.

---

## Live conversations (store build that exposes `SynaplanLiveVoice` — 👤 apply with that binary)

Do not publish this copy before a device build has passed journey J-LV-6 (button, loudspeaker,
interrupt) on an iPhone and an Android phone. The button stays hidden on older binaries. There
is no new in-app product: a live conversation draws on the existing plan budget, and a spent
budget opens the existing store subscription screen. The reviewer account must have budget left;
supply the credentials in App Store Connect / Play Console, not in this file.

| Locale | Description bullet | What's New |
|--------|--------------------|------------|
| en | `• Live conversation: press the waveform button next to the microphone and talk. You can interrupt the answer. The transcript stays in the same chat, and the time counts against your usage budget.` | `Live conversations: talk with Synaplan from the chat, interrupt the answer, and find the transcript in the same chat.` |
| de | `• Live-Gespräch: Tippe auf die Wellenform neben dem Mikrofon und sprich. Du kannst die Antwort unterbrechen. Das Transkript bleibt im selben Chat, die Zeit geht von deinem Nutzungsguthaben ab.` | `Live-Gespräche: Sprich mit Synaplan direkt im Chat, unterbrich die Antwort, und finde das Transkript im selben Chat.` |
| es | `• Conversación en vivo: pulsa el botón de onda junto al micrófono y habla. Puedes interrumpir la respuesta. La transcripción se queda en el mismo chat y el tiempo cuenta en tu presupuesto de uso.` | `Conversaciones en vivo: habla con Synaplan desde el chat, interrumpe la respuesta y encuentra la transcripción en el mismo chat.` |
| tr | `• Canlı konuşma: Mikrofonun yanındaki dalga biçimi düğmesine basın ve konuşun. Yanıtı bölebilirsiniz. Döküm aynı sohbette kalır ve süre kullanım bütçenizden düşer.` | `Canlı konuşmalar: Synaplan ile sohbetten konuşun, yanıtı bölün ve dökümü aynı sohbette bulun.` |

**Background use (👤 declare with that binary):** the conversation continues when the phone
locks or another app is opened. App Store Connect: mention in the review notes that the `audio`
background mode is used only while a live conversation or CarPlay voice is running. Play
Console: the foreground service type `microphone` needs the foreground-service declaration
(App content → Foreground service permissions) with a short video of a conversation that goes
on after the app left the screen. Then set `"declared": true` and `"declaredOn"` for that type in
`.github/play-declarations.json`: `store-rc.yml` refuses the Android upload while an entry is
pending, and `npm test` fails when the manifest uses a type the file does not list. If the
Play Console does not offer the declaration yet, take the signed bundle from a `store-rc.yml`
dry run and upload it to a draft internal release first. Walk journey J-LV-8 on an iPhone and an Android phone first:
start a conversation, lock the phone, keep talking, unlock, end.

**App Review notes (live conversations):** After sign-in, open a chat and press the waveform
button beside the microphone. Allow the microphone. Speak, then talk over the answer to
interrupt it. End from the panel. The transcript is in the same chat. The demo account has
usage budget remaining. Audio is sent to the AI provider configured for that chat and is not
stored by Synaplan. No separate purchase: the existing subscription covers it. Google and xAI
conversations stay on the Synaplan server; an admin switch can send the next OpenAI
conversation more directly, and it is off by default.

---

# Apple App Store

The texts live in [`_appstores/apple/metadata/`](../_appstores/apple/metadata), one folder per locale
(`en-US`, `de-DE`, `fr-FR`, `es-ES`, `tr`) and one file per field. Edit them there, not here.

- `production-promotion.yml` uploads only `release_notes.txt`, for all five locales. The other fields
  are entered in App Store Connect for the draft version, so keep the files equal to the listing.
- Everything except the promotional text changes only with a new app version.
- Support and privacy links go to the website in the language of the listing where that page exists.

---

# Google Play

> Play has no keyword field (the full description is indexed). Title ≤30, short description ≤80,
> full description ≤4000, release notes ≤500.

## English (en)

- **Title (≤30):** `Synaplan: AI Chat & Knowledge` (29)
- **Short description (≤80):** `Chat with leading AI models and your own documents — private, on any server.` (76)
- **Full description (≤4000):** same body as the App Store English description above.
- **Release notes (≤500):** `First v4.0 release: chat with leading AI models and your own documents, voice input, image generation, dark mode, and per-server sign-in.`

## German (de)

- **Title (≤30):** `Synaplan: KI-Chat & Wissen` (26)
- **Short description (≤80):** `Chatte mit Top-KI-Modellen und deinen Dokumenten – privat, auf jedem Server.` (76)
- **Full description (≤4000):** wie die deutsche App-Store-Beschreibung oben.
- **Release notes (≤500):** `Erstes v4.0-Release: chatte mit führenden KI-Modellen und deinen Dokumenten, Spracheingabe, Bildgenerierung, Dark Mode und Anmeldung pro Server.`

## Spanish (es)

- **Title (≤30):** `Synaplan: IA y Conocimiento` (27)
- **Short description (≤80):** `Chatea con los mejores modelos de IA y tus documentos, en tu servidor.` (70)
- **Full description (≤4000):** como la descripción de App Store en español, arriba.
- **Release notes (≤500):** `Primera versión v4.0: chatea con los mejores modelos de IA y tus documentos, entrada por voz, generación de imágenes, modo oscuro e inicio de sesión por servidor.`

## Turkish (tr)

- **Title (≤30):** `Synaplan: YZ Sohbet & Bilgi` (27)
- **Short description (≤80):** `Önde gelen YZ modelleri ve kendi belgelerinle sohbet — özel, her sunucuda.` (73)
- **Full description (≤4000):** yukarıdaki Türkçe App Store açıklamasıyla aynı.
- **Release notes (≤500):** `İlk v4.0 sürümü: önde gelen YZ modelleri ve kendi belgelerinle sohbet, sesli giriş, görsel üretimi, koyu mod ve sunucu bazlı oturum açma.`

---

## Screenshots (Epic 6 assets × this copy) — 👤 still to produce

Required sets (per launch locale where text appears in-image; otherwise reuse en):

- **iOS:** 6.9" (iPhone 16 Pro Max) and 6.5" required; 13" iPad if iPad is supported (👤 decide).
- **Android:** phone (min 2), 7" + 10" tablet if tablet supported; plus a 1024×500 feature graphic.

Suggested caption flow (keep ≤ ~6 words each, localized): 1) "Chat with leading AI models" ·
2) "Answers from YOUR documents" · 3) "Speak instead of type" · 4) "Generate images in chat" ·
5) "Your data, your server".
