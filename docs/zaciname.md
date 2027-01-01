# Začínáme s PressDraftem

Od instalace po první zveřejněný článek. English version: [Getting started](getting-started.md).

## Jak to funguje

PressDraft nechá Clauda psát články pro váš web s WordPressem a ukládat je tam jako **koncepty**. Pracujete v jedné
složce na svém počítači, v **projektu**. Dáte do ní poznámky, skripty a screenshoty; Claude vedle nich napíše článek,
anonymizuje, co se nesmí zveřejnit, a po schválení plánu nahraje koncept. Koncept si přečtete ve WordPressu, případně
ho tam opravíte, a zveřejníte ho sami.

| Kdo | Co dělá |
|---|---|
| vy | dodáte podklady, schválíte osnovu a každý plán, prohlédnete obrázky, zveřejníte ve WordPressu |
| Claude | přečte podklady, napíše článek vaším stylem, anonymizuje, zkontroluje, naplánuje a nahraje koncept |
| PressDraft | převede článek na bloky WordPressu, zapisuje jen koncepty, nikdy nepřepíše úpravy udělané ve WordPressu |

Projekt vypadá po rozběhnutí prvního článku takhle:

```
muj-blog/                      ← projekt: v této složce otevírejte Clauda
├─ pressdraft.config.json      ← profil webu (vytvoří ho nastavení)
├─ styleguide.md               ← jak se píše (vyplníte s Claudem)
├─ anonymization.json          ← co se nikdy nesmí zveřejnit
├─ .gitignore                  ← originály a pravidla nejdou do gitu
├─ inbox/
│  └─ meteostanice/            ← podklady k jednomu článku
├─ articles/
│  └─ 2026-12-19-meteostanice/
│     ├─ article.md            ← text článku (Markdown)
│     ├─ images/               ← anonymizované obrázky, ty se nahrávají
│     ├─ scripts/              ← anonymizované skripty
│     ├─ source/               ← vaše originály; odsud se do článku obrázky neberou
│     └─ pressdraft.json       ← ID příspěvku a obrázků; neměnit
└─ published/                  ← hotové články
```

### Kam jdou vaše data

| Kam | Co |
|---|---|
| model AI | všechno, co Claude čte: podklady, **originály obrázků**, pravidla stylu i **pravidla anonymizace** se jmény, která v nich uvedete. Model běží u svého poskytovatele (Anthropic, u ChatGPT OpenAI); jen u modelu na vašem počítači (jde to v NEXI Studiu) data zůstávají u vás. |
| váš WordPress | koncept a obrázky, které článek používá, až schválíte plán |
| váš disk | celý projekt s originály |

**Anonymizace chrání to, co jde na web, ne to, co čte model.** Co model vidět nesmí, začerněte, ořízněte nebo vynechte
*ještě předtím*, než to dáte do `inbox/`. Víc: [zabezpečení, anglicky](../SECURITY.md#where-your-data-goes).

## 1. Co potřebujete

- **Claude Code**, v aplikaci Claude (karta Code) nebo v terminálu, a účet Claude, který ho smí používat. Viz
  [dokumentace Claude Code](https://code.claude.com/docs/en/overview).
- **Node.js 22 nebo novější**, jediný program k instalaci. Na [nodejs.org](https://nodejs.org) stáhněte verzi LTS
  a spusťte instalátor s výchozími volbami. Nevíte, jestli ho máte? Zeptejte se Clauda: „Je nainstalovaný Node.js 22
  nebo novější?“ Nic dalšího není potřeba; úpravy obrázků umí sám plugin.
- **Web s WordPressem, který vlastníte**, a účet, který smíte pro nástroj použít. Všechno si nejdřív vyzkoušejte na
  WordPressu, který vlastníte a kde pokusy nevadí, třeba na kopii webu nebo na druhém malém webu.

## 2. Připravte WordPress

**Požadavky na web**

- **REST API je dostupné.** Otevřete v prohlížeči `https://<váš web>/?rest_route=/`: měl by se ukázat text začínající
  `{"name":`. Pokud se ukáže chybová stránka, API blokuje bezpečnostní plugin nebo hosting.
- **Hesla aplikací jsou zapnutá.** WordPress je má od verze 5.6, některé bezpečnostní pluginy je ale vypínají. Fungují
  jen přes https, kromě webu na vašem počítači.
- **Hosting předává hlavičku `Authorization`.** Některé hostingy s Apachem ji zahazují a pak každý požadavek skončí
  chybou 401, i když je heslo správně. Pomůže řádek v souboru `.htaccess` webu, který vám může doplnit podpora hostingu:

  ```apache
  SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1
  ```

- **Kategorie existují.** PressDraft nikdy kategorii nezakládá; vytvořte je nejdřív ve WordPressu. Nové štítky se
  zakládají také ve WordPressu; PressDraft používá existující.

**Účet pro nástroj.** Nejlepší je samostatný uživatel WordPressu, třeba `writer-bot`, abyste mohli jeho heslo kdykoli
zrušit zvlášť. Zvolte jeho roli:

| Role | Autor nových konceptů | Riziko |
|---|---|---|
| **Šéfredaktor** (Editor) | kterýkoli uživatel, kterého uvedete v nastavení, nastaví se sám | účet smí upravovat i příspěvky jiných |
| **Redaktor** (Author) | vždy tento účet; autora změníte ve WordPressu | bezpečnější: účet mění jen vlastní příspěvky |

Nikdy nepoužívejte administrátora.

**Heslo: teď nic nedělejte.** PressDraft se přihlašuje *heslem aplikace* tohoto účtu; funguje jen pro programy a dá se
kdykoli zrušit. Ručně ho nevytváříte: v kroku 6 nastavení otevře WordPress v prohlížeči, vy kliknete na **Schválit**
a heslo půjde rovnou do úložiště hesel vašeho systému. Stačí znát jméno a heslo, kterými se jako tento účet
přihlašujete.

## 3. Nainstalujte plugin

V relaci Code v aplikaci Claude, nebo v Claude Code v terminálu napište (Claude Code 2.1.275 nebo novější):

```
/plugin install pressdraft --marketplace Vector-Vision/pressdraft
```

Ve starších verzích dva příkazy:

```
/plugin marketplace add Vector-Vision/pressdraft
/plugin install pressdraft@pressdraft
```

V aplikaci Claude jde také **+** → **Add plugins**; PressDraft se tam objeví, až bude přidaný jeho marketplace, třeba
druhou dvojicí příkazů.

## 4. Vyplňte adresu

- **Aplikace Claude:** instalace žádný formulář neotevře. Otevřete **Settings → Plugins → PressDraft → Settings**
  (s označením **Needs setup**), zadejte adresu a klikněte na **Save**.
- **Terminál:** `/plugin install` se na adresu zeptá. Později: `/plugin` → **Installed** → PressDraft →
  **Configure options**, nebo `/plugin configure pressdraft@pressdraft`.

| Pole | Povinné | Co zadat |
|---|---|---|
| Main site: address | ano | adresu webu přesně tak, jak je v prohlížeči, např. `https://blog.example.org` |
| Main site: account for the upload | ne | nechte prázdné; přinese ho schválení v kroku 6 |
| Main site: application password | ne | nechte prázdné; přinese ho schválení v kroku 6. Vyplněné spolu s účtem má přednost před uloženým; bez účtu se nepoužije |
| Main site: author of new drafts | ne | uživatelské jméno (slug) uživatele WordPressu, který má být autorem |
| Test site: … | ne | totéž pro testovací web |

**Nastavení platí pro relace spuštěné po uložení.** Po změně začněte novou relaci. Bez adresy Claude Code nástroje
PressDraftu vůbec nespustí a plugin zůstane označený **Needs setup**.

Claude se na heslo nikdy neptá a vy ho do konverzace nikdy nepište.

## 5. Založte projekt a otevřete ho

Vytvořte pro web prázdnou složku, třeba `Dokumenty/muj-blog`.

- **Aplikace Claude:** otevřete kartu **Code**, zvolte tuto složku jako složku nové relace a relaci spusťte.
- **Terminál:** přejděte do složky (`cd Dokumenty/muj-blog`) a spusťte `claude`.

Kdykoli pracujete na článcích, otevírejte Clauda v této složce.

## 6. Nastavte web

Řekněte:

> Nastav můj web s WordPressem pro PressDraft.

**Napoprvé WordPress požádá o schválení.** Nastavení otevře v prohlížeči stránku vašeho webu:

1. Je-li prohlížeč přihlášený do WordPressu jako někdo jiný, třeba jako administrátor, zkopírujte adresu do
   anonymního okna. Heslo vznikne tomu, kdo je přihlášený.
2. Přihlaste se jako účet z kroku 2 a potvrďte schválení připojení (anglicky **Yes, I approve of this connection**).
   Samotné přihlášení nestačí. Schválení platí 30 minut.
3. Stránka ukáže, že PressDraft heslo převzal. Vraťte se do konverzace a řekněte „Pokračuj.“ Nastavení ověří účet a
   heslo uloží do úložiště hesel systému (Správce pověření Windows, Klíčenka macOS, Secret Service v Linuxu), jen pro
   tento web. Heslo nikdy neuvidíte ani nekopírujete.

WordPress 7.0 a novější pošle heslo PressDraftu sám. U staršího WordPressu otevře nastavení místo toho stránku
pressdraftu: připojení schvalte na stránce, na kterou odkazuje, heslo, které WordPress ukáže, zkopírujte a vložte tam.
Účet administrátora se odmítne a jeho heslo se hned zruší.

Claude se zeptá na pár věcí (jazyk hlášek, jestli jde o testovací web, kdo schvaluje plány) a nastavení pak:

- se přihlásí a řekne, co role účtu znamená pro autora,
- načte kategorie, štítky, autory a bloky, které váš web nabízí,
- zapíše profil `pressdraft.config.json`, pravidla stylu `styleguide.md` a pravidla anonymizace `anonymization.json`,
- vytvoří složky `inbox/`, `articles/` a `published/`, v `inbox/` s krátkým README,
- zapíše `.gitignore`, díky kterému podklady v `inbox/`, složky `source/` a pravidla anonymizace nejdou
  do gitu.

Žádný existující soubor nezmění; do existujícího `.gitignore` jen doplní chybějící řádky a řekne které. Spusťte ho
znovu, kdykoli přidáte kategorie nebo změníte šablonu webu: „Načti znovu kategorie mého webu.“

## 7. Vyplňte pravidla stylu a anonymizace

Oba soubory začínají jako neutrální šablony. Řekněte:

> Vyplňme spolu pravidla stylu a pravidla anonymizace.

Claude se ptá a odpovědi zapisuje do souborů. Co do nich patří:

- **Pravidla stylu:** jazyk a tón webu, jak oslovujete čtenáře, obvyklá délka, stavba článku (úvod, kroky, shrnutí),
  oddíly, které má každý článek (např. „Zdroje“), jak se popisuje kód a obrázky, slova, která používáte nebo ne. Hodně
  pomůže odkaz na jeden nebo dva vaše nejlepší články.
- **Pravidla anonymizace:** všechno, co se nikdy nesmí zveřejnit: jména lidí a firem, vaše domény a názvy serverů,
  interní adresy, jména zákazníků a uživatelů, ID účtů. Můžete uvést přesné hodnoty i vzory a neškodné výjimky jako
  `example.com`. Soubor se na WordPress nenahrává a git ho ignoruje, ale **Claude ho čte, takže model dostane všechno,
  co v něm je**. Na to, co model nesmí znát, použijte místo přesné hodnoty vzor, nebo to do podkladů nedávejte.

## 8. Dejte Claudovi podklady

V `inbox/` založte pro každý článek jednu složku, třeba `inbox/meteostanice/`, a dejte do ní všechno k článku. Přidejte
větu, o čem má článek být, třeba do souboru `zadani.md`, nebo to řekněte Claudovi.

**Model přečte všechno, i originály** ([kam jdou vaše data](#kam-jdou-vaše-data)). Hesla, klíče a všechno, co model vidět
nesmí, začerněte dřív, než sem soubor dáte; anonymizované kopie vznikají až potom a jen pro web.

| Podklady | Funguje | Poznámka |
|---|---|---|
| poznámky, osnovy, odkazy | `.md`, `.txt` | k odkazům větu, k čemu jsou |
| skripty a kód | `.ps1`, `.py`, `.sh`, `.js`, `.json`, `.yaml`, … | čtou se celé; anonymizované kopie jdou do `scripts/` |
| screenshoty a fotky | `.png`, `.jpg`, `.jpeg` | Claude je vidí; plugin umí tyto dva formáty anonymizovat |
| jiné obrázky | `.webp`, `.gif` | Claude je vidí, ale pro úpravy je nejdřív uložte jako PNG |
| fotky z telefonu | `.heic` | nečitelné: vyexportujte je jako JPEG |
| PDF | `.pdf` | krátké se čtou celé; pokud Claude dlouhý nepřečte, uložte potřebné stránky jako samostatné PDF |
| Word, Excel | `.docx`, `.xlsx` | nečitelné: uložte jako PDF nebo text, tabulky jako CSV |

**Obrázky.** Na screenshoty PNG, na fotky JPEG. Screenshoty pořizujte ve skutečné velikosti, ne zmenšené; šířka
1200 až 2000 pixelů stačí a větší plugin umí zmenšit. Očíslujte je v pořadí, v jakém patří do článku, třeba
`01-konzole.png`. Co nepotřebujete, pokud jde, ořízněte už při pořízení.

Co Claude umí přečíst, popisuje [dokumentace Claude Code](https://code.claude.com/docs/en/tools-reference).

## 9. Nechte Clauda napsat článek

S PressDraftem jde pracovat dvěma způsoby:

- **Skill `/pressdraft:article`** projde celou cestu: od podkladů po koncept. Claude ho použije sám, když požádáte
  o článek; můžete také napsat `/pressdraft:article`.
- **Agent `pressdraft:editor`** je na hotové články: kontrolu, nahrání, odkaz na další díl, změnu na jednom místě.
  Požádejte o něj jménem: „Ať PressDraft editor zkontroluje a nahraje článek …“.

Řekněte například:

> Napiš článek z inbox/meteostanice.

Claude přečte podklady a **navrhne osnovu**: titulek, nadpisy, kategorie, štítky, který obrázek kam patří, a otázky
k tomu, co není jasné. Odpovězte a osnovu schvalte nebo upravte. Claude pak založí `articles/<datum>-<název>/`, přesune
podklady do její složky `source/` a napíše `article.md` podle vašich pravidel stylu.

`article.md` je obyčejný Markdown: přečtete a upravíte ho v jakémkoli textovém editoru. Jak bude vypadat na webu,
uvidíte v konceptu ve WordPressu.

Další věty, které fungují:

| Chcete | Řekněte |
|---|---|
| přehled článků a podkladů | „Jaké mám články?“ |
| kontrolu | „Zkontroluj článek meteostanice.“ |
| změnu | „Zkrať úvod.“ / „Přidej oddíl o kalibraci.“ |
| sérii | „Rozděl to na dva díly.“ |
| nahrání | „Nahraj to na test.“ / „Nahraj to do WordPressu.“ |

## 10. Obrázky: anonymizované kopie

Kontroly PressDraftu hledají soukromé údaje v textu a ve skriptech, **ne v obrázcích**. Na každý obrázek Claude použije
nástroj `redact_image`: zakryje oblasti, které určí, plnou barvou, umí obrázek oříznout a zmenšit a kopii zapíše bez
metadat (poloha, fotoaparát, autor) do `images/`. Originál ve `source/` zůstane, jak je.
PressDraft nahraje přesně ty obrázky, které článek používá, proto je článek smí brát jen z `images/`; plán vypíše každý
soubor a soubor ze `source/` v něm je chyba.

Claude si každou kopii znovu prohlédne. **Prohlédněte si ji i vy**: otevřete soubory v `images/` a zkontrolujte každý
roh, titulkový pruh, karty, oznámení a odlesky. Pokud něco zůstalo, řekněte „V 01-konzole.png je dole pořád vidět
uživatelské jméno.“

## 11. Schvalte plán a nahrajte koncept

Než se do WordPressu cokoli zapíše, ukáže vám Claude **plán**: web, jestli se koncept vytvoří nebo změní, obrázky,
kategorie, štítky, autora a upozornění, a kód plánu. Vypadá takhle:

```text
Článek: Jak číst meteostanici
Cíl: test, https://test.example.org
Výsledek: vytvořit
použít: kategorie Počasí (id 4)
nahrát: obrázek images/01-konzole.png (nový)
nahrát: obrázek images/02-stanice.jpg (nový)
vytvořit: příspěvek (koncept, slug jak-cist-meteostanici)
Upozornění: Kontrola nečte obrázky (počet: 2). Než plán schválíte, každý si prohlédněte.
Zapíše se jen koncept. Schvaluje: Jana.
Kód plánu: B9C875FD37E1EB3F
```

Schvalujete dvakrát, a obojí je záměr:

1. **Plán, v konverzaci.** Přečtěte ho a řekněte „Ano, nahraj to.“ Claude smí zapsat jen tento plán; když se článek
   nebo příspěvek změní, udělá nový plán a zeptá se znovu.
2. **Nástroj, v Claude Code.** Claude Code se zeptá, jestli smí Claude spustit `upload_draft` (nebo `edit_block`).
   Povolte to jednou. Nevolte povolení natrvalo: právě tento dotaz zajišťuje, že každý zápis schválil člověk.

Po nahrání Claude ohlásí stav (`draft`), ID a odkaz na koncept.

## 12. Korektura a zveřejnění ve WordPressu

Otevřete koncept ve WordPressu, přečtěte ho a opravte, co chcete, rovnou tam. **Úpravy ve WordPressu zůstanou**:
PressDraft je nikdy nepřepíše. Když článek nahrajete znovu, plán řekne `edited-in-wordpress` (upraveno ve WordPressu),
ukáže rozdíly a nic nezapíše. Claude změny převezme do `article.md`, jen když o to požádáte.

Příspěvek zveřejněte ve WordPressu. PressDraft nikdy nezveřejňuje.

## 13. Po zveřejnění

- Řekněte Claudovi: „Článek meteostanice je zveřejněný.“ Claude přesune jeho složku do `published/`.
- **Série:** „Doplň do 1. dílu odkaz na další díl.“ Claude změní jen ten jeden blok.
- **Oprava zveřejněného článku** se dělá po blocích, nikdy celá: „Ve zveřejněném článku oprav rychlost větru
  v tabulce.“ Claude ukáže starý a nový blok; změna je veřejná hned po schválení.

## Když něco nejde

| Problém | Co dělat |
|---|---|
| Claude nemá nástroje PressDraftu nebo říká, že se plugin nespustil | Je vyplněná adresa (krok 4)? Bez ní Claude Code nástroje nespustí; pak začněte novou relaci. Zeptejte se Clauda: „Je nainstalovaný Node.js 22 nebo novější?“ Pokud ne, nainstalujte ho (krok 1). Ověřte, že je plugin zapnutý (Settings → Plugins, nebo `/plugin` → Installed). Po instalaci nebo změně nastavení začněte novou relaci. |
| Nastavení říká, že heslo přišlo, ale web neodpověděl včas | Neschvalujte znovu. Řekněte „Pokračuj“: nastavení pokračuje se stejným heslem. Pomalý web může potřebovat několik takových kroků. |
| Nastavení říká, že ve WordPressu mohlo zůstat nepoužité heslo „PressDraft“ | Dřívější schválení neskončilo uloženým heslem. Ve WordPressu v části Uživatelé → Profil → Hesla aplikací zrušte to heslo „PressDraft“, které se nepoužívá (uložené má nedávné „Naposledy použito“). |
| Codex: nástroj říká, že nezná složku projektu | Začněte konverzaci ve složce svého webu. Codex pak tu složku nástroji předá; jinak se na ni nástroj zeptá. |
| Odpověď je „working“ | Web odpovídá pomalu. V Claude Code a Codexu práce pokračuje: řekněte „Pokračuj“. V NEXI Studiu výsledek zatím není: agent má v téže odpovědi zavolat znovu; když odpověď místo toho ukončí, řekněte „Pokračuj“. Nic se nezapíše dvakrát. |
| Nastavení čeká na schválení, ale prohlížeč se neotevřel | Řekněte si Claudovi o odkaz na schválení a otevřete ho sami (v anonymním okně, jste-li přihlášení jako někdo jiný). |
| Nastavení hlásí, že web hesla aplikací nenabízí | Vypnul je bezpečnostní plugin, nebo web nemá https. Požádejte správce webu, aby je povolil. |
| Nastavení odmítlo administrátora | Přihlaste se jako účet pro nástroj, třeba v anonymním okně, a spusťte nastavení znovu. |
| Nastavení hlásí, že heslo nejde uložit | Systém nemá úložiště hesel, které PressDraft umí použít (v Linuxu nainstalujte `secret-tool` a klíčenku). Zadejte místo toho účet a heslo aplikace do nastavení (krok 4). |
| 401, „nepřihlášeno“, „neplatné údaje“ | Heslo bylo ve WordPressu zrušeno, nebo je v nastavení špatné. Řekněte „Zapomeň uložené heslo“ a spusťte nastavení znovu, nebo opravte nastavení (heslo **aplikace**, ne přihlašovací heslo). Ověřte, že hesla aplikací nevypnul bezpečnostní plugin. Je-li obojí správně, hosting zahazuje hlavičku `Authorization` (krok 2). |
| Přihlášení je „vyplněné jen napůl“, nebo výsledek upozorňuje na heslo aplikace bez účtu | V nastavení je jen heslo, nebo jen účet. Viz [Heslo v nastavení, které nejde vymazat](#heslo-v-nastavení-které-nejde-vymazat). |
| 403, „nemáte oprávnění“ | Role účtu je příliš nízká (Přispěvatel nebo Odběratel), nebo REST API blokuje bezpečnostní plugin. |
| Web neodpovídá nebo REST API není nalezeno | Zkontrolujte adresu: přesně jako v prohlížeči, s `www` nebo bez, s `https`. PressDraft nesleduje přesměrování. Otevřete `https://<váš web>/?rest_route=/` v prohlížeči. |
| „Heslo patří k jinému webu“ | Adresa v profilu a v nastavení se liší, třeba s `www` a bez. Nic se neodeslalo. Sjednoťte je. |
| Chybí kategorie | Založte ji ve WordPressu a řekněte „Načti znovu kategorie mého webu.“ |
| Plán říká `edited-in-wordpress` | Není to chyba: někdo upravil koncept ve WordPressu a ta verze platí. Nic se nenahraje. |
| Obrázek je odmítnutý (WebP, GIF, HEIC) | Uložte ho jako PNG (screenshoty) nebo JPEG (fotky) a dejte ho znovu do `source/`. |

### Heslo v nastavení, které nejde vymazat

V aplikaci Claude vypadá pole s heslem prázdné, i když je v něm heslo uložené. Vymazat ho tam nejde: prázdné pole nechá
staré heslo být a mezera se neuloží (vyzkoušeno ve Windows v prosinci 2026). Když je k němu účet prázdný, zbude v nastavení
jen půlka přihlášení. Zvolte první možnost, která vám vyhovuje:

1. **Nechte to být.** Když jste připojení schválili ve WordPressu (krok 6), PressDraft použije uložené přihlášení, staré
   heslo nikam neposílá a ve výsledku na něj jen upozorní. Když ještě schválené není, řekněte „Nastav můj web“ a
   schvalte ho. Je-li naopak vyplněný jen účet, musí být stejný jako ten schválený; jinak ho v nastavení vymažte.
2. **Doplňte celé přihlášení.** Do nastavení zadejte účet i jeho platné heslo aplikace. To pak má přednost před uloženým.
3. **Odstraňte jen to staré heslo.** Ve Windows je v souboru `.credentials.json` ve složce `.claude` ve vaší domovské
   složce (`%USERPROFILE%\.claude\.credentials.json`). Dokumentace Claude Code tenhle postup nepopisuje; máme ho jen
   vyzkoušený. V souboru jsou i vaše přihlášení ke Claudovi a k dalším službám, proto ho nikomu neposílejte, nevkládejte
   do konverzace a upravte ho sami:
   1. Úplně ukončete aplikaci Claude (i v oznamovací oblasti) a Claude Code v terminálech.
   2. Zkopírujte soubor jako zálohu do stejné složky.
   3. V textovém editoru najděte `pluginSecrets`, v něm `pressdraft@pressdraft`, a smažte jen položku
      `main_app_password` (u testovacího webu `test_app_password`) i s čárkou, která by po ní zbyla. Nic jiného neměňte.
   4. Uložte, spusťte aplikaci a řekněte „Zkontroluj připojení k mému webu“.
   5. Když vše funguje, zálohu smažte: jsou v ní stejná přihlášení. Když se aplikace nespustí nebo vás odhlásila,
      ukončete ji a vraťte zálohu zpět.

   Na macOS bývají tato hesla v Klíčence, ne v souboru; tam zvolte první nebo druhou možnost.

Heslo, které už nepoužíváte, zrušte i ve WordPressu (**Uživatelé → Profil → Hesla aplikací**).

## Aktualizace a odinstalace

**Aktualizace.** Pluginy z jiných marketplaces než od Anthropicu se samy neaktualizují, dokud to nezapnete.
Aktualizace hned: `/plugin` → **Installed** → PressDraft → **Update now**, nebo v terminálu
`claude plugin update pressdraft@pressdraft`. Nová verze platí od další relace. Automatické aktualizace: `/plugin` →
**Marketplaces** → PressDraft → zapnout auto-update. Po aktualizaci si přečtěte [seznam změn](../CHANGELOG.md): nová
verze může mít nová nastavení. Zdroj:
[dokumentace Claude Code, Discover and install plugins](https://code.claude.com/docs/en/discover-plugins).

**Odinstalace.** Nejdřív řekněte „Zapomeň uložené heslo mého webu“: nástroj `forget_password` ho smaže z úložiště
hesel systému. Pak `/plugin uninstall pressdraft@pressdraft` a pro marketplace `/plugin marketplace remove
pressdraft`. Vyplněná nastavení zůstanou v konfiguraci Claude Code. Zrušte heslo i ve WordPressu (**Uživatelé →
Profil → Hesla aplikací**, `/wp-admin/profile.php#application-passwords-section`), pak je k ničemu, ať zůstalo kdekoli.
Složky projektu a vašich článků se odinstalace nedotkne.

## ChatGPT (Codex)

PressDraft funguje i s Codexem v aplikaci ChatGPT: stejné nástroje i skill, jen s vlastním manifestem. Vyzkoušeno
v aplikaci ChatGPT ve Windows: 2026-12-27 z místní složky, 2026-12-28 přidáním z GitHubu včetně otázky na autora,
v obou případech proti místnímu testovacímu webu. Zatím nevyzkoušeno: stránka schválení ve WordPressu z aplikace
(heslo už bylo uložené), macOS a Linux.

1. **Node.js 22 nebo novější** a **WordPress** jako v krocích 1 a 2.
2. **Instalace v aplikaci:** na stránce **Pluginy** klikněte na **Přidat**. V okně **Přidat tržiště s pluginy** zadejte
   do pole **Zdroj** `Vector-Vision/pressdraft` (aplikace přijme repozitář na GitHubu, adresu Gitu nebo místní složku),
   pole **Git reference** a **Řídké cesty** nechte prázdná a klikněte na **Přidat tržiště**. Pak nainstalujte PressDraft
   z katalogu tohoto tržiště (**Procházet katalog**). Detail nainstalovaného pluginu ukazuje MCP server PressDraft,
   skill Article a verzi.

   **Nebo v terminálu**, kde funguje příkaz `codex`:

   ```
   codex plugin marketplace add Vector-Vision/pressdraft
   codex plugin add pressdraft@pressdraft
   ```

   `codex plugin list` pak ukáže `pressdraft@pressdraft  installed, enabled`. Nástroje jsou v konverzacích začatých
   po instalaci.
3. **Projekt:** začněte konverzaci ve složce svého webu, jako v kroku 5. PressDraft bere pracovní složku konverzace
   jako projekt; nikdy nepracuje ve složce pluginu, v domovské složce ani v kořeni disku.
4. **Nastavení webu:** Codex nemá nastavení pluginu, adresu tedy řekněte v konverzaci:

   > Nastav můj web s WordPressem https://blog.example.org pro PressDraft.

   Schválení ve WordPressu je stejné jako v kroku 6 a heslo jde do úložiště hesel systému, jen pro tuto adresu. Smí-li
   účet nastavit autorem jiného uživatele, Codex se pak zeptá, kdo má být autorem nových konceptů; odpověď se zapíše do
   profilu a platnou odpovědí je i přihlášený účet.
5. **Schvalování:** platí schválení plánu v konverzaci: před každým nahráním uvidíte plán i s autorem a Codex nahraje
   jen plán, který jste schválili. Na dialog aplikace se nespoléhejte. Nástroje, které zapisují (`setup`, `list_terms`,
   který obnovuje profil, `upload_draft`, `edit_block`, `redact_image`, `forget_password`), v Codexu schválení
   potřebují, ale v desktopové aplikaci ho ve výchozím stavu dává AI posuzovatel („Approve for me“) a vás se pak nikdo
   neptá. Chcete-li je schvalovat sami, zvolte v ovládání oprávnění pod polem pro zprávu **Ask for approval** (názvy
   podle anglické dokumentace OpenAI, česká aplikace je může pojmenovat jinak), nebo v konfiguraci Codexu nastavte
   `approvals_reviewer = "user"` ([OpenAI: Auto-review](https://learn.chatgpt.com/docs/sandboxing/auto-review)).
6. **Pomalý web:** volání odpoví nejpozději asi za 45 sekund. Je-li web pomalejší, odpověď je „working“ a práce
   pokračuje; Codex se zeptá znovu a dostane výsledek. Nic se nezapíše dvakrát.
7. **Články:** kroky 7 až 13 jsou stejné; kde stojí Claude, je to Codex.

**Odinstalace:** řekněte „Zapomeň uložené heslo mého webu“, pak plugin odinstalujte v jeho detailu v aplikaci
(**Odinstalovat**, nebo `codex plugin remove pressdraft@pressdraft` v terminálu) a tržiště odeberte příkazem
`codex plugin marketplace remove pressdraft`. Heslo zrušte i ve WordPressu, jak je popsáno výše.

## Claude Desktop a NEXI Studio: balíček

Pro aplikace, které instalují balíček `.mcpb` (MCP Bundle), je jeden soubor se stejnými nástroji:
`pressdraft-<verze>.mcpb`. Tyto aplikace samy k souborům projektu nemají přístup, proto balíček přidává tři nástroje:
`guide` (jak tu psát článek, s pravidly skillu, styleguidem a pravidly vašeho webu), `read_file` (inbox, podklady
a články včetně obrázků) a `write_article` (zapíše článek do jeho složky a zkontroluje ho). Dosáhnou jen do složky pro
články, nikdy do domovské složky, přes odkaz ven z ní ani do souborů jiného článku, a nikdy nepřepíšou změnu, která
mezitím vznikla.

**Kde soubor vzít:** otevřete [poslední vydání](../../../releases/latest) a v části
**Assets** stáhněte `pressdraft-<verze>.mcpb`. Nic se nemusí sestavovat. Balíček není podepsaný: instalujte jen soubor,
který jste sami stáhli z tohoto repozitáře. V textu vydání je kontrolní součet SHA-256 souboru; v PowerShellu ho pro
váš soubor ukáže `Get-FileHash <soubor>`. Kdo si ho chce raději sestavit: `npm ci` a `npm run mcpb` v kopii repozitáře
vytvoří `dist-mcpb/pressdraft-<verze>.mcpb`.

**Dvě nastavení**, na která se aplikace při instalaci zeptá:

| Nastavení | Co vyplnit |
|---|---|
| Složka pro články | vlastní složka projektu. Výchozí je složka `pressdraft` ve vaší domovské složce; NEXI Studio ji ukazuje jako `${HOME}/pressdraft`, což znamená totéž. Když neexistuje, vznikne. Ne samotná domovská složka ani kořen disku. |
| Adresa webu | adresa vašeho WordPressu přesně jako v prohlížeči. Může zůstat prázdná; pak ji řekněte v konverzaci. |

Pole pro heslo tu záměrně není: heslo přijde schválením ve WordPressu jako v kroku 6 a uloží se do úložiště hesel
systému.

### Claude Desktop

Vyzkoušeno v aplikaci ve Windows (2026-12-29) s testovacím webem: instalace ze souboru, nastavení webu, článek
z inboxu, plán, schválení a nahrání konceptu se správným autorem. Heslo webu už bylo v úložišti systému, schválení ve
WordPressu se proto z Claude Desktop nezkoušelo.

1. **WordPress** jako v kroku 2. Node.js není potřeba: Claude Desktop má vlastní.
2. **Instalace:** v Claude Desktop **Settings → Desktop app**, **Manage** u Extensions (ve starším rozvržení
   **Settings → Extensions**), pak **Advanced settings → Install Extension…**, vyberte soubor a postupujte podle výzev
   ([Claude Help Center: Getting started with local MCP servers on Claude Desktop](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop),
   čteno 2026-12-28). Balíček není podepsaný, Claude Desktop ho přesto nainstaluje. Vyplňte obě nastavení
   a zkontrolujte, že je rozšíření zapnuté: dokud povinné nastavení chybí, Claude Desktop ho sám nezapne.
3. **Nastavení webu:** v nové konverzaci řekněte „Nastav můj web s WordPressem pro PressDraft.“ V prohlížeči se otevře
   stránka schválení ve WordPressu; schvalte ji a pak řekněte „Pokračuj“. Pokud účet smí za autora určit jiného
   uživatele, Claude se vás zeptá, kdo to je.
4. **První článek:** podklady dejte do složky `inbox/<téma>/` ve složce pro články a řekněte „Napiš článek
   z inbox/<téma>.“ Claude nejdřív zavolá `guide` a drží se ho: osnova, text, kontrola, plán a po vašem schválení
   plánu nahrání.
5. **Schvalování:** platí schválení plánu v konverzaci. Claude Desktop se může ptát i na povolení jednotlivých
   nástrojů.
6. **Aktualizace:** soubor nainstalovaný ručně se ručně i aktualizuje: soubor nové verze nainstalujte stejně.
   **Odinstalace:** nejdřív řekněte „Zapomeň uložené heslo mého webu“, pak otevřete rozšíření v seznamu rozšíření
   a odeberte ho tam (Help Center tento krok nepopisuje). Heslo zrušte i ve WordPressu, jak popisuje „Aktualizace
   a odinstalace“. Složka pro články zůstane.

Zatím nevíme: jestli Claude Desktop ukáže výchozí složku vyplněnou, nebo jako `${HOME}/pressdraft` (obojí znamená
složku `pressdraft` ve vaší domovské složce), a jestli ukáže modelu obrázky z `read_file` (když ne, Claude řekne, že
je neviděl).

### NEXI Studio

Vyzkoušeno v okně aplikace (2026-12-29) s testovacím webem a malými místními modely: import, nastavení se schválením
ve WordPressu, článek z inboxu, plán, schválení a nahrání konceptu se správným autorem.

Malý místní model píše slabší text než velký a snáz se ztratí. Pomáhá posílat kroky po jednom (nastavení, článek,
plán, schválení) a článek před schválením přečíst.

NEXI Studio spouští server pro každou odpověď agenta a po ní ho ukončí. PressDraft s tím počítá: schválení čeká
v malém samostatném procesu a nahrávání přerušené uprostřed najde a dokončí další plán, nikdy ho neudělá dvakrát.

1. **WordPress** jako v kroku 2. Node.js není potřeba: server spouští NEXI Studio samo.
2. **Import:** na obrazovce **MCP servery** **Importovat .mcpb…**, vyberte soubor, složku pro články zvolte tlačítkem
   **Vybrat…** (nebo nechte `${HOME}/pressdraft`: složka `pressdraft` ve vaší domovské složce), vyplňte adresu
   a klikněte na **Importovat a přidat**. Server se objeví mezi externími servery.
3. **V konverzaci:** server vyberte v Chatu pod **+ → 🔌 MCP servery…**, nebo u agenta v záložce **Nástroje**. Každé
   volání nástroje se schvaluje podle **Nastavení → Agenti**; nástroje PressDraftu povolte, když se aplikace zeptá.
4. **Nastavení webu:** „Nastav můj web s WordPressem pro PressDraft.“ Odpověď obsahuje odkaz na schválení; když se
   prohlížeč neotevřel, otevřete ho sami. Schvalte ho ve WordPressu a v nové zprávě řekněte „Pokračuj“. Pokud účet smí
   za autora určit jiného uživatele, agent se vás zeptá, kdo to je.
5. **První článek:** jako v Claude Desktop, krok 4. Agent zavolá `guide` a pracuje přes `read_file`
   a `write_article`. Platí plán, který schválíte v konverzaci. Plán končí řádkem `Kód plánu: …`; schvalte ho větou,
   kterou agent nabídne, např. „Schvaluji plán B9C875FD37E1EB3F“. Když agent žádný kód neukázal, neschvalujte:
   požádejte o plán znovu.
6. **Aktualizace:** **Importovat .mcpb…** s novým souborem a „nahradit novou verzí“. **Odinstalace:** nejdřív
   „Zapomeň uložené heslo mého webu“, pak **Odebrat** u serveru (smaže i rozbalený balíček). Heslo zrušte i ve
   WordPressu. Složka pro články zůstane.

Dobré vědět o NEXI Studiu:

- K modelu dojde jen text: obrázek z `read_file` se ukáže jako „[netextový obsah]“ a agent řekne, že ho neviděl.
  Obrázky si prohlédněte sami.
- NEXI Studio nepošle volání, jehož argumenty vypadají jako tajný údaj: `password`, `pwd` nebo `heslo`, za nimi
  `:` nebo `=` a hodnota, token nebo soukromý klíč, i v textu článku. Takový příklad napište bez dvojtečky
  a rovnítka, např. `-Password <heslo>`, nebo tu část souboru upravte sami.
- Když nástroj hlásí, že složku pro články nejde použít, importujte balíček znovu se zaškrtnutým „nahradit novou
  verzí“ a složku vyberte tlačítkem **Vybrat…**; použije ji nová konverzace.
- Volání smí trvat nejvýš 2 minuty; PressDraft po 100 sekundách odpoví „working“ a agent má v téže odpovědi zavolat
  znovu. „working“ znamená, že výsledek zatím není: žádný plán, nic nenahráno. Když odpověď skončí dřív (malý model to
  udělat může), další volání začne znovu od začátku; u pomalého webu řekněte „Pokračuj“ ještě jednou. PressDraft čte
  web po několika požadavcích naráz a nahrávání v poslední čtvrtině volání nezačne žádný zápis, aby se nepřerušil.
- Když autora nových konceptů nikdo nevybral a účet vybírat smí, plán na to upozorní. Řekněte, kdo je autor (třeba
  i váš vlastní účet), a agent to uloží nástrojem `setup`.
- Agent běží na místním modelu. Jeho článek i plán kontrolujte o to pečlivěji.

## Dál

- [Reference](reference.md) (anglicky): nástroje, profil, hlavička článku, náhledový obrázek, Markdown a co je
  zaručeno. Náhledový obrázek (`featured_image`) je soubor ve složce článku (např. `images/stanice.jpg`, s
  `featured_image_alt`), číslo (ID) obrázku z knihovny médií (ve WordPressu **Média → Knihovna**, klikněte na obrázek,
  číslo je v adrese za `item=`), nebo `auto`: obrázek podle první kategorie článku, pokud ho máte v profilu
  (`featuredImages`); jinak článek náhledový obrázek nedostane.
- [Bezpečnost](../SECURITY.md) (anglicky): hesla, rizika a co plugin nechrání.
- [Pro programátory](library.md) (anglicky): knihovna, příkazový řádek a vývoj.
