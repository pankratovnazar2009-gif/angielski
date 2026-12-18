# Gryzek 😋 — angielskie słówka dla dzieci

Gryzek to włochaty potworek, który zjada angielskie słówka. Strona to `index.html`, a wspólne dane trzyma mały serwer `api/school.js` (Vercel Function + Upstash Redis). Z każdego urządzenia widać ten sam kabinet.

## Kto co robi

- **Administrator** wchodzi na główny adres → „🛠️ Administrator” → PIN.
  - W zakładce „🛠️ Admin” dodaje nauczycielki, ustawia i zmienia im PIN-y (same cyfry, 4–8).
  - Widzi wszystkie dzieci i może przypisać dziecko do nauczycielki.
- **Nauczycielka** wchodzi na główny adres → „👩‍🏫 Nauczycielka” → swój PIN.
  - Dodaje dzieci, wybiera im tematy i wysyła każdemu jego **link** (z kodem QR).
  - Przy dziecku dodaje **rodzica** („➕ Rodzic”) i wysyła mu link rodzica.
  - Tworzy i edytuje zestawy słówek: ręcznie, z listy albo ze zdjęcia. Baza tematów jest wspólna.
  - Postępy i wyniki dzieci widzi od razu („📊 Wyniki”).
- **Rodzic** wchodzi swoim linkiem (PIN nieobowiązkowy). Widzi tylko swoje dziecko i wybiera mu tematy z bazy.
- **Dziecko** nie ma loginu ani PIN-u. Jego kluczem jest link. Link działa zawsze: nowe tematy dziecko widzi od razu.

## Tematy

- Każdy zestaw ma obowiązkowy **temat** (np. „Unit 3”, „Zwierzęta”).
- Nowe dziecko nie dostaje tematów automatycznie. Aplikacja tylko proponuje „Unit 3”.
- Słówka edytuje się wiersz po wierszu: ✕ usuwa słówko, „➕ Dodaj słówko” dodaje nowe.

## Nauka

1. Karty ze słówkami.
2. Gry: wybór tłumaczenia (duże kolorowe przyciski), pary, układanie z literek, pisanie, gramatyka, **🧱 Ułóż zdanie** (polskie zdanie → angielskie z wyrazów) i **🗨️ Rozmowa z Gryzkiem** (pytanie → odpowiedź słowem albo zdaniem). Przy zestawie dziecko wybiera, ile słówek ma gra: 4, 8, 12, 16 albo wszystkie. Domyślną liczbę ustawia nauczycielka w Ustawieniach.
3. Test z oceną od 1 do 6 (część pytań to układanie zdań). Jest też „Wielki test” z całego tematu.

Zdania do układania i rozmowę nauczycielka dopisuje w edytorze zestawu. Unit 3 ma je gotowe.

## Lekcja online

- Przy dziecku przycisk **🎓 Lekcja**: nauczycielka wybiera materiał na lekcję i robi z dzieckiem ćwiczenia na swoim ekranie.
- **🎡 Koło fortuny** (tylko na lekcji): koło losuje słówko po polsku, dziecko mówi je po angielsku (albo odwrotnie).
- **📘 Ładne zasady we własnych zestawach**: w edytorze zestawu przyciski (nagłówek, ważne, zakreślacz, kolory, tabelka, lista, ramka „uwaga”, podpowiedź) i podgląd „tak zobaczy dziecko”. Przycisk **✨ Ułóż ładnie** układa tekst nauczycielki w nagłówek, tabelki i kolory bez zmiany treści — działa od razu, bez żadnego klucza. Jeśli w Vercel jest zmienna **ANTHROPIC_API_KEY**, ten sam przycisk korzysta z AI (Claude); aplikacja pokazuje, gdyby AI dopisało jakieś słowo, i pozwala przywrócić tekst.
- Ćwiczenia z lekcji nie liczą się do postępów dziecka — w domu wszystko jest czyste.
- **🖍️ Tablica** (osobna dla każdego dziecka, przycisk na lekcji i przy dziecku): strony jasne, w kratkę albo ciemne; długopis, flamaster, zakreślacz, tekst, gumka, kolory, cofnij/ponów, pełny ekran. Zadanie ze zrzutu ekranu: „🖼️ Zadanie z obrazka” albo Ctrl+V — i pisanie po nim.
- **📌 Zadanie domowe**: nauczycielka sama zaznacza zestawy z aplikacji i/lub strony tablicy (plus opis). Tylko zaznaczone zestawy dostają znaczek 📌. Zadane strony tablicy dziecko otwiera u siebie, pisze odpowiedzi na swojej warstwie i oddaje „✅ Gotowe”; nauczycielka widzi ✍️/✅.
- **🎡 Koło fortuny**: na lekcji nauczycielka wybiera działy (zestawy), z których koło losuje słówka, i liczbę słówek (4, 8, 12, 16, 20 albo wszystkie).

Dzieci poniżej 10 lat mają łatwiejszy tryb. Aplikacja działa bez dźwięku.

## Punkty i nagrody

- ⭐ za każdą dobrą odpowiedź, bonus za test na 100%, za każdy dzień nauki i za odznaki.
- Dziecko wymienia punkty w **sklepie nagród** i dostaje kod do pokazania nauczycielce.
- Nauczycielka zmienia nagrody, ich ceny i zasady punktów. Dzieci widzą zmiany od razu.

## Wygląd

Do wyboru jest 5 motywów: Kolorowy, Kopalnia (pikselowy), Tor przeszkód (klocki), Neonowa arena i Spokojny (neutralny).

## Serwer

- Vercel → projekt → **Storage** → **Upstash for Redis** (darmowy plan) → podłączyć do projektu → Redeploy. Funkcja czyta `KV_REST_API_URL` i `KV_REST_API_TOKEN` (albo `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`).
- Przy pierwszym wejściu na główny adres strona prosi o PIN administratora.
- Dopóki serwer nie ma bazy, główny adres działa jak dawniej (dane tylko na tym urządzeniu). Stare linki `?d=` / `?r=` też dalej działają.
- Dane sprzed serwera: zaloguj się na urządzeniu, na którym były, i kliknij „📦 Przenieś na serwer”. Potem wyślij dzieciom nowe linki — ich postępy z telefonu przeniosą się same.
