<!-- Generated from the Help page in src/vrij-loon.html by `grunt readme`; do not edit -->

# Vrij Loon

- [Wat is Vrij Loon?](#wat)
- [Hoe werkt dit, wat moet ik doen?](#hoe)
- [Voor softwareontwikkelaars: hoe maak ik een release van een nieuwe versie?](#release)
- [Waar worden mijn gegevens opgeslagen?](#database)
- [Hoe veilig zijn de opgeslagen gegevens?](#veilig)
- [Hoe maak ik een backup?](#backup)
- [Hoe werkt de backup naar Dropbox, Google Drive of OneDrive?](#online-backup)
- [Wat is mijn loonheffingennummer?](#loonnummer)
- [Wat is een inkomstenverhouding?](#inkverh)
- [Hoe doe ik aangifte bij de Belastingdienst?](#aangifte)
- [Nog te doen](#todo)
- [Licentie](#license)

<a name="wat"></a>

### Wat is Vrij Loon?

Vrij Loon is een open programma dat door iedereen vrij gebruikt kan worden om loonstaten en loonstroken te maken die u moet bijhouden als u een eigen loonadministratie beheert. Alhoewel het project begon als een test om nieuwe technieken uit te proberen, is het wel de bedoeling dat Vrij Loon een correct (maar vooralsnog beperkt) alternatief biedt voor betaalde diensten.

Vooralsnog wordt eigenlijk alleen een DGA-loon zonder werknemersverzekeringen en zonder aftrekposten ondersteund. Hulp bij het implementeren van ontbrekende berekeningen wordt zeer op prijs gesteld.

<a name="hoe"></a>

### Hoe werkt Vrij Loon, wat moet ik doen?

**Vrij Loon draait volledig in uw browser.** Uw gegevens blijven op uw eigen computer en gaan **nooit** naar een website. Alleen als u dat zelf instelt, gaat er een [versleutelde backup](#online-backup) naar uw eigen Dropbox, Google Drive of OneDrive.

<img src="docs/gegevens.png" width="620" alt="U werkt met Vrij Loon in de browser op uw eigen computer, waar ook uw gegevens staan. Alleen een optionele, versleutelde backup gaat naar Dropbox, Google Drive of OneDrive.">

U kunt Vrij Loon op twee manieren gebruiken:  
- **Als los bestand:** download `vrij-loon.single.html` uit de map `dist` en dubbelklik erop. Dit werkt ook zonder internet.  
- **Via een website** met Vrij Loon: u hoeft niets te downloaden en kunt, als de website dat aanbiedt, automatisch een online backup maken.  
Wij houden de laatste versie van Vrij Loon op onze [website](https://rustyx.org/vrij-loon/) beschikbaar. Uw gegevens gaan nooit naar deze website.

Beide bewaren uw gegevens in uw browser, maar los van elkaar. Overstappen kan met een [backup](#backup).

Volg de volgende stappen:  
- Stap 1: Voeg een werkgever toe  
- Stap 2: Voeg een werknemer toe <small>_Let wel, werknemers zijn niet uniek per werkgever, maar uniek binnen de app_</small>  
- Stap 3: Voeg een inkomstenverhouding toe <small>_Dit is meestal gelijk aan een arbeidsovereenkomst_</small>  
- Stap 4: Maak een loonuitdraai!

Voor een volledige uitleg van de invoervelden bij de inkomstenverhouding verwijzen wij u naar het [Handboek Loonheffingen](https://www.belastingdienst.nl/wps/wcm/connect/nl/personeel-en-loon/) van de Belastingdienst.

<a name="release"></a>

### Voor softwareontwikkelaars: hoe maak ik een release van een nieuwe versie?

1. Pas het versienummer in `package.json` en `package-lock.json` aan: `0.<belastingjaar>.<volgnummer>`, bijvoorbeeld `0.2027.1`.
2. `npm ci`, `bower update`
3. `npm test`, `grunt build`
4. `git commit`, `git push`
5. Upload (eventueel) de map `dist` naar uw webserver.

Instellingen voor uw eigen website zet u in een bestand `config.json` naast `vrij-loon.html`; zie `config.example.json`. Dit bestand is niet verplicht, staat niet in git en is voor iedereen leesbaar: zet er geen geheimen in. Met `privacyUrl` verschijnt in het menu een link naar uw privacyverklaring.

Met `dropbox` kunnen gebruikers een versleutelde backup in hun eigen Dropbox bewaren. Maak daarvoor in de App Console van Dropbox een app met toegang tot 'App folder', geef die de rechten `files.metadata.read`, `files.content.read` en `files.content.write`, sta 'public clients' (PKCE) toe en registreer het https-adres van de map met `vrij-loon.html` als redirect URI, met een `/` aan het eind. Zet de app key in `appKey` en precies datzelfde adres in `redirectUri`. Het app secret is niet nodig.

Met `google` kan dat ook in Google Drive. Zet daarvoor in een project in de Google Cloud Console de Google Drive API aan, voeg bij 'Data access' de scope `.../auth/drive.file` toe en maak een OAuth-client van het type 'Web application' met het https-adres van de map met `vrij-loon.html`, met een `/` aan het eind, als 'Authorized redirect URI'. Zet de client-ID in `clientId` en precies datzelfde adres in `redirectUri`. Publiceer de app bij 'Audience', anders kunnen alleen de testgebruikers die u daar opgeeft zich aanmelden, telkens voor hooguit 7 dagen.

Google geeft alleen toegang aan wie het client secret kent. Dat mag niet in `config.json` staan, dus hebt u op uw website een klein script nodig dat het toevoegt; zet het adres daarvan in `tokenUrl`. Het script krijgt een POST met `grant_type=authorization_code`, `code` en `code_verifier`, of met `grant_type=refresh_token` en `refresh_token`. Het stuurt die met `client_id`, `client_secret` en bij een `code` ook `redirect_uri` door naar `https://oauth2.googleapis.com/token`, en geeft het antwoord en de statuscode van Google terug. Laat het alleen verzoeken van uw eigen website toe (`Origin`) en niets opslaan of loggen. Geef bij een storing nooit de fout `invalid_grant`: dan moet de gebruiker zich opnieuw aanmelden.

Met `onedrive` kan het in OneDrive, voor persoonlijke Microsoft-accounts. Registreer daarvoor in het Microsoft Entra admin center een app voor 'Personal accounts only', met het https-adres van de map met `vrij-loon.html`, met een `/` aan het eind, als redirect URI van het type 'Single-page application', en geef die de gedelegeerde rechten `Files.ReadWrite.AppFolder` en `offline_access`. Zet de application ID in `clientId` en precies datzelfde adres in `redirectUri`. Een client secret is niet nodig.

Pas `README.md` niet rechtstreeks aan: `grunt build` maakt dit bestand van de Help-pagina in `src/vrij-loon.html`. Tekst die alleen in de README moet staan, krijgt daar `class="hidden"`. Met `grunt readme` werkt u alleen de README bij.

<a name="database"></a>

### Waar worden mijn gegevens opgeslagen?

In uw browser, op uw eigen computer, en nooit op een website, ook niet op die waar u Vrij Loon opent. Alleen als u zelf een [backup naar Dropbox, Google Drive of OneDrive](#online-backup) instelt, gaat er een versleutelde kopie naar uw eigen account daar.

<a name="veilig"></a>

### Hoe veilig zijn de opgeslagen gegevens?

Op dit moment worden de gegevens als platte tekst opgeslagen in de localStorage van uw browser. Het sandbox-beveiligingsmodel van uw browser zorgt ervoor dat deze gegevens niet door derde partijen (bv. andere websites) kunnen worden ingezien. Zelf kunt u de opgeslagen gegevens in de meeste browsers inzien via de Developers Toolbox. Raadpleeg hiervoor de Help van uw browser.

**Let op!**  
De gegevens in de localStorage worden (meestal) verwijderd als u de 'Tijdelijke Internetbestanden' leegt. Het wordt dus ten zeerste aangeraden om aan het eind van elke sessie een backup te maken van de gegevens.

<a name="backup"></a>

### Hoe maak ik een backup?

Om een backup te maken klikt u in de bovenste menubalk op 'Backup', vervolgens op 'Download Database'. Er wordt automatisch een zipbestand met daarin de gehele database gedownload.

Om een database terug te zetten klikt u weer op 'Backup' en vervolgens klikt u op 'Kies Bestand' onder 'Restore Database'. In de pop-up die verschijnt, selecteert u een eerder gedownload zipbestand met daarin de backup van de database. De backup wordt na selectie direct teruggezet.

**Let op!**  
Het wordt ten zeerste aangeraden om aan het eind van elke sessie een backup te maken van de gegevens. Zie ook [Hoe veilig zijn de opgeslagen gegevens?](#veilig).

<a name="online-backup"></a>

### Hoe werkt de backup naar Dropbox, Google Drive of OneDrive?

Niet elke website met Vrij Loon biedt dit aan. Zo ja, dan staat in het menu 'Backup' ook 'Verbind met Dropbox', 'Verbind met Google Drive' of 'Verbind met OneDrive'. U kunt er meer dan een tegelijk gebruiken; dan gaat elke wijziging naar allemaal. Vrij Loon bewaart dan na elke wijziging een backup: bij Dropbox en OneDrive in een eigen map onder 'Apps', bij Google Drive in de map 'Vrij Loon'. Bij uw andere bestanden kan Vrij Loon niet.

De backup wordt in uw browser versleuteld met een wachtwoord dat u bij het verbinden kiest. Uw browser onthoudt de sleutel, niet het wachtwoord. U hebt het wachtwoord weer nodig op een andere computer, in een andere browser of nadat u de gegevens van uw browser hebt gewist.

Van elke dag waarop u iets wijzigt, blijft een backup bewaard. Met 'Terugzetten uit …' kiest u er een. U kunt ook elke tussentijdse backup kiezen: bij Dropbox die van de laatste 30 dagen, afhankelijk van uw abonnement, bij Google Drive tot 200 per dag en bij OneDrive allemaal, zonder einddatum. Staan de gegevens in uw browser op dat moment nog niet in de backup, dan worden ze eerst bewaard. Verbindt u een tweede dienst, dan krijgt de backup daar hetzelfde wachtwoord, tenzij er al een backup met een ander wachtwoord staat. Daarna kunt u het per dienst wijzigen. Een eerdere backup houdt het wachtwoord waarmee die is gemaakt, ook als u het later wijzigt. Vrij Loon verwijdert geen backups; dat kunt u daar zelf doen.

Bij Dropbox en Google Drive blijft u aangemeld tot u de toegang intrekt; Google beëindigt die ook als u Vrij Loon een half jaar niet gebruikt. Bij OneDrive verloopt de aanmelding na een dag. U kunt dan gewoon doorwerken. Een balk bovenaan meldt dat de backup niet is bijgewerkt en laat u opnieuw verbinden. Is de backup intussen vanaf een andere computer gewijzigd, dan kiest u zelf welke gegevens u houdt. Vrij Loon voegt ze niet samen.

Trek de toegang van Vrij Loon in uw Google-account niet in zolang u de backups in Google Drive nog nodig hebt. Vrij Loon kan ze daarna mogelijk niet meer openen, ook niet als u opnieuw verbinding maakt.

**Let op!**  
Niemand kan het wachtwoord herstellen. Bent u het kwijt en zijn ook de gegevens in uw browser weg, dan is de backup onbruikbaar. Het zipbestand van 'Download Database' is niet versleuteld en heeft geen wachtwoord.

<a name="loonnummer"></a>

### Wat is mijn loonheffingennummer?

Als u loon gaat uitbetalen, moet u zich aanmelden bij de Belastingdienst als werkgever. Dit kunt u met behulp van dit formulier doen: [Melding Loonheffingen Aanmelding Werkgever](https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/themaoverstijgend/programmas_en_formulieren/melding_loonheffingen_aanmelding_werkgever).

Het is ook aan te raden om het Handboek Loonheffingen door te nemen; zie hiervoor het [stappenplan](https://www.belastingdienst.nl/bibliotheek/handboeken/html/boeken/HL/stappenplan.html). Het is met name belangrijk om stap 3 aandachtig door te nemen.

<a name="inkverh"></a>

### Wat is een inkomstenverhouding?

Simpel gezegd is een inkomstenverhouding meestal gelijk aan de dienstbetrekking. De combinatie van het loonheffingennummer, het burgerservicenummer van de werknemer en het nummer inkomstenverhouding moet uniek zijn. U kunt dus meerdere inkomstenverhoudingen met één werknemer hebben.

Zie voor meer informatie het Handboek Loonheffingen, [stap 3.4](https://www.belastingdienst.nl/bibliotheek/handboeken/html/boeken/HL/stappenplan-stap_3_loonadministratie_aanleggen.html#HL-03.4).

<a name="aangifte"></a>

### Hoe doe ik aangifte bij de Belastingdienst?

U kunt gebruikmaken van het aangifteprogramma loonheffingen van de Belastingdienst. Dit programma kunt u downloaden op www.belastingdienst.nl nadat u bent ingelogd op 'Inloggen voor ondernemers'.

Zie voor meer informatie het Handboek Loonheffingen, [stap 11.2.1](https://www.belastingdienst.nl/bibliotheek/handboeken/html/boeken/HL/stappenplan-stap_11_loonheffingen_aangeven_en_betalen.html#HL-d108e303).

<a name="todo"></a>

### Nog te doen

De volgende punten staan nog op onze verlanglijst om te implementeren; suggesties en/of hulp hierbij zijn welkom!

- [ ] Unittests  
- [ ] Mogelijkheid toevoegen om bedragen op een loonuitdraai aan te passen (bv. een eenmalige uitbetaling toevoegen)  
- [ ] Kilometervergoeding aanpassen, rekening houdend met de onbelaste grondslag  
- [ ] Aftrekposten toevoegen  
- [ ] Berekeningen voor werknemersverzekeringen toevoegen?  
- [ ] Backups versleutelen  
- [ ] Database versleutelen  
- [ ] Mogelijkheid toevoegen om de (versleutelde) database op te slaan in een remote object store  
- [ ] Automatische versiecontrole toevoegen  
- [ ] Automatisch aangifte doen via Digipoort, zie o.a. stap 11.2.1 in het Handboek Loonheffingen

<a name="license"></a>

### Licentie

Door gebruik te maken van deze tool gaat u akkoord met de licentie.

VrijLoon  
Copyright © 2017 Pndtech BV  
Copyright © 2023-2026 Effisoft BV

This program is free software: you can redistribute it and/or modify  
it under the terms of the GNU General Public License as published by  
the Free Software Foundation, either version 3 of the License, or  
(at your option) any later version.

This program is distributed in the hope that it will be useful,  
but WITHOUT ANY WARRANTY; without even the implied warranty of  
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the  
GNU General Public License for more details.

You should have received a copy of the GNU General Public License  
along with this program. If not, see <http://www.gnu.org/licenses/>.
