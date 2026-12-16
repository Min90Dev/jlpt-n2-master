# JLPT N2 마스터 · JLPT N2 Master

한국어 화자를 위한 **오프라인 JLPT N2 종합 학습 안드로이드 앱**이에요. 기초부터 마스터까지 4레벨, 60일 데일리 유닛으로 문자·어휘, 문법, 독해, 회화, 청해를 한 권의 교재처럼 공부하고, 유닛마다 실제 N2 형식 테스트를 풀어요. 홈 화면 복습 위젯도 들어 있어요.

An offline, all-in-one JLPT N2 study app for Android, written for Korean speakers. 4 levels × 15 daily units, real-format N2 unit tests, mock exams, spaced-repetition review and a home screen review widget.

## 다운로드 · Download

[apk/jlpt-n2.apk](apk/jlpt-n2.apk) 를 받아 설치하세요 (파일 화면에서 다운로드 버튼). Android 7.0 이상, 인터넷 권한 없음.

SHA-256: `717d2de5f9df5d7e916019d3813ec15a2f9625a048da265d1accc040067d4762`

Get [apk/jlpt-n2.apk](apk/jlpt-n2.apk). Android 7.0+, no internet permission.

## 웹 버전 · Web

설치 없이 브라우저에서 바로 쓸 수 있어요: **https://min90dev.github.io/jlpt-n2-master/**

- 아이폰: Safari로 열고 공유 버튼 → **홈 화면에 추가**하면 앱처럼 쓸 수 있어요.
- 안드로이드: Chrome 메뉴 → **홈 화면에 추가** (또는 앱 설치).
- 한 번 열고 나면 인터넷 없이도 돼요. 학습 기록은 그 브라우저 안에 저장되고, 앱과는 따로예요 (설정 → 백업 코드로 옮길 수 있어요).
- 홈 화면 복습 위젯은 안드로이드 앱에만 있어요. 듣기는 브라우저의 일본어 음성을 써요.

Use it in the browser with no install at the link above, and add it to the home screen to use it offline. The review widget is Android-only.

## 수록 내용 · Contents

| 레벨 | 유닛 | 내용 |
|---|---|---|
| 1 기초 | 1–15 | N3 핵심 복습과 N2 입문 |
| 2 중급 | 16–30 | N2 핵심 문법·어휘 |
| 3 상급 | 31–45 | 문어체·사회 주제 |
| 4 마스터 | 46–60 | 고난도 N2·실전 완성 |

- 어휘 1,200개 (예문·번역, 실전 문제 540개)
- 한자 480자 (음훈·훈음·단어, 문제 300개)
- 문법 240개 (접속·설명·예문 3개, 文法形式の判断·文の組み立て 문제)
- 독해 지문 60개 (전체 번역, 문제 178개: 短文·中文·長文·統合理解·主張理解·情報検索)
- 회화 60개, 청해 120문항 (課題理解·ポイント理解·概要理解·統合理解), 即時応答 180문항
- 유닛 테스트(70점 이상 통과 시 다음 유닛), 레벨 모의고사, 종합 모의고사(180점 환산), 영역 훈련
- 간격 반복(SRS) 복습, 오답노트, 사전 검색, 백업·복원
- 홈 화면 위젯: 배운 단어·한자·문법을 알아요/몰라요로 복습, 결과는 앱 기록에 합쳐짐

## 알아 두세요 · Notes

- 모든 문장과 문제는 이 앱을 위해 새로 작성했고, **원어민 검수를 거치지 않았어요.** 틀린 부분은 Issue로 알려 주세요.
- 청해와 발음 듣기는 휴대폰의 **일본어 TTS 음성**으로 읽어요. 일본어 음성 데이터(예: Google 음성 엔진)가 필요하고, 실제 시험 음성과 억양이 달라요.
- 독해·청해 속 수치와 기관은 학습용으로 지어낸 것이에요.

All sentences and questions were written for this app and have **not been reviewed by a native speaker**. Listening uses the phone's Japanese text-to-speech voice.

## 구조 · Structure

```
content/            학습 콘텐츠 원본 (영역별 uNN.json), SPEC.md 규격, curriculum.json
app/www/            웹앱 (index.html, css/app.css, js/app.js, js/data.js)
docs/               GitHub Pages 웹 버전 (build/make_web.py 로 생성)
apk/                설치용 APK
app/src/            네이티브: WebView + JS 브리지 + 홈 위젯 (android.* 만 사용)
app/res/            위젯 레이아웃·아이콘 등 리소스
build/              Android SDK 없이 빌드하는 스크립트
```

## 빌드 · Build

Java 17+ 와 Python 3 (`cryptography`) 이 필요해요. Android SDK 없이 Maven Central 에서 `android-all`(Robolectric)과 `dalvik-dx` 를 받아 빌드해요.

```
python3 build/make_data.py   # content/*.json → app/www/js/data.js
python3 build/make_web.py    # app/www → docs/ (웹 버전, Pillow 필요)
bash build/build.sh          # → dist/jlpt-n2.apk (서명 키는 build/keys/ 에 처음 한 번 생성)
```

서명 키는 저장소에 포함하지 않아요. 직접 빌드하면 새 키로 서명되므로, 릴리스 APK 위에 덮어 설치할 수 없어요.
