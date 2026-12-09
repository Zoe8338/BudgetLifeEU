// Localisation for outgoing BudgetLife.eu emails.
//
// Emails are rendered in the recipient's chosen language (User.language,
// set from the notification-settings form). Any language without a
// dictionary here falls back to English, so adding a language is a pure
// data change: add an object to DICTS and list it in EMAIL_LANGS.
//
// Prices, dates and country names are formatted per locale with Intl, so
// currency symbols and decimal separators follow the email language.

type Vars = Record<string, string | number>;

type Dict = Record<string, string>;

const en: Dict = {
  "verify.subject": "Your BudgetLife.eu verification code",
  "verify.heading": "Verify your email address",
  "verify.intro": "Welcome to BudgetLife.eu! To complete your sign-in, please use the verification code below.",
  "verify.expires": "This code expires in {minutes} minutes.",
  "verify.ignore": "If you didn't request this verification, you can safely ignore this email.",
  "verify.label": "Your verification code",

  "alert.priceDrop.subject": "Price drop: {title}",
  "alert.priceDrop.heading": "Good news! The price has changed.",
  "alert.priceDrop.intro": "One of the products you're tracking on BudgetLife.eu has changed price.",
  "alert.priceDrop.badge": "{pct}% cheaper",
  "alert.priceDrop.saved": "You saved {amount} compared to the previous recorded price.",
  "alert.priceDrop.cta": "View product on BudgetLife.eu",

  "alert.priceUp.subject": "Price changed: {title}",
  "alert.priceUp.heading": "The price has changed.",
  "alert.priceUp.intro": "One of the products you're tracking on BudgetLife.eu has changed price.",
  "alert.priceUp.badge": "{pct}% more expensive",
  "alert.priceUp.increase": "The price increased by {amount} compared to the previous recorded price.",

  "alert.restock.subject": "Back in stock: {title}",
  "alert.restock.heading": "It's available again!",
  "alert.restock.intro": "Good news! A product on your BudgetLife.eu watchlist has become available.",
  "alert.restock.badge": "In stock",
  "alert.restock.cta": "View availability",

  "alert.onSale.subject": "On offer: {title}",
  "alert.onSale.heading": "A product on your watchlist is on offer.",
  "alert.onSale.intro": "One of the products you're tracking on BudgetLife.eu has a new offer.",
  "alert.onSale.badge": "On offer",
  "alert.onSale.cta": "View product on BudgetLife.eu",

  "alert.generic.subject": "Update on a product you're tracking",
  "alert.generic.heading": "Update on your watchlist",
  "alert.generic.cta": "View product on BudgetLife.eu",

  "product.priceNow": "Now",
  "product.priceWas": "Was",
  "product.priceLabel": "Price",
  "product.availability": "Availability",
  "product.available": "Available",
  "product.unavailable": "Currently unavailable",
  "product.lastChecked": "Last checked {time}",
  "product.leafletOffer": "Leaflet offer",
  "product.promo": "Offer",

  "alert.reason.price": "You're receiving this email because you enabled price notifications for this product.",
  "alert.reason.restock": "You're receiving this email because you enabled availability notifications for this product.",
  "alert.reason.generic": "You're receiving this email because you're tracking this product on BudgetLife.eu.",
  "alert.manage": "Manage notification preferences",

  "test.subject": "BudgetLife.eu test email",
  "test.heading": "It works!",
  "test.intro": "This is a test email from your BudgetLife.eu admin dashboard. If you can read this, email delivery is working.",

  "footer.tagline": "Helping you discover and track products and prices.",
  "footer.reason": "You're receiving this email because you have an account or an active notification on BudgetLife.eu.",
  "footer.visit": "Visit BudgetLife.eu",
  "footer.manage": "Manage notifications",
  "footer.privacy": "Privacy Policy",
  "footer.terms": "Terms of Service",
  "footer.support": "Contact / Support",
  "footer.productNotice": "Prices and availability can change at any time; BudgetLife.eu records snapshots at crawl time and cannot guarantee a shop's current price.",
};

const pt: Dict = {
  "verify.subject": "O seu código de verificação BudgetLife.eu",
  "verify.heading": "Verifique o seu endereço de email",
  "verify.intro": "Bem-vindo à BudgetLife.eu! Para concluir o início de sessão, utilize o código de verificação abaixo.",
  "verify.expires": "Este código expira em {minutes} minutos.",
  "verify.ignore": "Se não solicitou esta verificação, pode ignorar este email.",
  "verify.label": "O seu código de verificação",

  "alert.priceDrop.subject": "Baixa de preço: {title}",
  "alert.priceDrop.heading": "Boas notícias! O preço mudou.",
  "alert.priceDrop.intro": "Um dos produtos que segue na BudgetLife.eu mudou de preço.",
  "alert.priceDrop.badge": "{pct}% mais barato",
  "alert.priceDrop.saved": "Poupa {amount} em relação ao preço anterior registado.",
  "alert.priceDrop.cta": "Ver produto na BudgetLife.eu",

  "alert.priceUp.subject": "Preço alterado: {title}",
  "alert.priceUp.heading": "O preço mudou.",
  "alert.priceUp.intro": "Um dos produtos que segue na BudgetLife.eu mudou de preço.",
  "alert.priceUp.badge": "{pct}% mais caro",
  "alert.priceUp.increase": "O preço aumentou {amount} em relação ao preço anterior registado.",

  "alert.restock.subject": "Novamente disponível: {title}",
  "alert.restock.heading": "Está novamente disponível!",
  "alert.restock.intro": "Boas notícias! Um produto da sua lista de vigilância na BudgetLife.eu voltou a estar disponível.",
  "alert.restock.badge": "Em stock",
  "alert.restock.cta": "Ver disponibilidade",

  "alert.onSale.subject": "Em promoção: {title}",
  "alert.onSale.heading": "Um produto da sua lista de vigilância está em promoção.",
  "alert.onSale.intro": "Um dos produtos que segue na BudgetLife.eu tem uma nova oferta.",
  "alert.onSale.badge": "Em promoção",
  "alert.onSale.cta": "Ver produto na BudgetLife.eu",

  "alert.generic.subject": "Atualização de um produto que segue",
  "alert.generic.heading": "Atualização da sua lista de vigilância",
  "alert.generic.cta": "Ver produto na BudgetLife.eu",

  "product.priceNow": "Agora",
  "product.priceWas": "Antes",
  "product.priceLabel": "Preço",
  "product.availability": "Disponibilidade",
  "product.available": "Disponível",
  "product.unavailable": "Indisponível de momento",
  "product.lastChecked": "Verificado pela última vez a {time}",
  "product.leafletOffer": "Oferta de folheto",
  "product.promo": "Oferta",

  "alert.reason.price": "Está a receber este email porque ativou as notificações de preço para este produto.",
  "alert.reason.restock": "Está a receber este email porque ativou as notificações de disponibilidade para este produto.",
  "alert.reason.generic": "Está a receber este email porque segue este produto na BudgetLife.eu.",
  "alert.manage": "Gerir preferências de notificação",

  "test.subject": "Email de teste da BudgetLife.eu",
  "test.heading": "Funciona!",
  "test.intro": "Este é um email de teste do seu painel de administração BudgetLife.eu. Se consegue ler isto, o envio de emails está a funcionar.",

  "footer.tagline": "A ajudá-lo a descobrir e seguir produtos e preços.",
  "footer.reason": "Está a receber este email porque tem uma conta ou uma notificação ativa na BudgetLife.eu.",
  "footer.visit": "Visitar a BudgetLife.eu",
  "footer.manage": "Gerir notificações",
  "footer.privacy": "Política de Privacidade",
  "footer.terms": "Termos de Serviço",
  "footer.support": "Contacto / Apoio",
  "footer.productNotice": "Preços e disponibilidade podem mudar a qualquer momento; a BudgetLife.eu regista snapshots no momento da recolha e não pode garantir o preço atual da loja.",
};

const de: Dict = {
  "verify.subject": "Ihr BudgetLife.eu-Bestätigungscode",
  "verify.heading": "Bestätigen Sie Ihre E-Mail-Adresse",
  "verify.intro": "Willkommen bei BudgetLife.eu! Um Ihre Anmeldung abzuschließen, verwenden Sie bitte den Bestätigungscode unten.",
  "verify.expires": "Dieser Code läuft in {minutes} Minuten ab.",
  "verify.ignore": "Wenn Sie diese Bestätigung nicht angefordert haben, können Sie diese E-Mail ignorieren.",
  "verify.label": "Ihr Bestätigungscode",

  "alert.priceDrop.subject": "Preis gesenkt: {title}",
  "alert.priceDrop.heading": "Gute Nachrichten! Der Preis hat sich geändert.",
  "alert.priceDrop.intro": "Eines der Produkte, die Sie auf BudgetLife.eu beobachten, hat sich im Preis geändert.",
  "alert.priceDrop.badge": "{pct}% günstiger",
  "alert.priceDrop.saved": "Sie sparen {amount} gegenüber dem zuletzt erfassten Preis.",
  "alert.priceDrop.cta": "Produkt auf BudgetLife.eu ansehen",

  "alert.priceUp.subject": "Preis geändert: {title}",
  "alert.priceUp.heading": "Der Preis hat sich geändert.",
  "alert.priceUp.intro": "Eines der Produkte, die Sie auf BudgetLife.eu beobachten, hat sich im Preis geändert.",
  "alert.priceUp.badge": "{pct}% teurer",
  "alert.priceUp.increase": "Der Preis ist um {amount} gegenüber dem zuletzt erfassten Preis gestiegen.",

  "alert.restock.subject": "Wieder verfügbar: {title}",
  "alert.restock.heading": "Es ist wieder verfügbar!",
  "alert.restock.intro": "Gute Nachrichten! Ein Produkt auf Ihrer BudgetLife.eu-Merkliste ist wieder verfügbar.",
  "alert.restock.badge": "Auf Lager",
  "alert.restock.cta": "Verfügbarkeit ansehen",

  "alert.onSale.subject": "Im Angebot: {title}",
  "alert.onSale.heading": "Ein Produkt auf Ihrer Merkliste ist im Angebot.",
  "alert.onSale.intro": "Eines der Produkte, die Sie auf BudgetLife.eu beobachten, hat ein neues Angebot.",
  "alert.onSale.badge": "Im Angebot",
  "alert.onSale.cta": "Produkt auf BudgetLife.eu ansehen",

  "alert.generic.subject": "Aktualisierung zu einem beobachteten Produkt",
  "alert.generic.heading": "Aktualisierung Ihrer Merkliste",
  "alert.generic.cta": "Produkt auf BudgetLife.eu ansehen",

  "product.priceNow": "Jetzt",
  "product.priceWas": "Vorher",
  "product.priceLabel": "Preis",
  "product.availability": "Verfügbarkeit",
  "product.available": "Verfügbar",
  "product.unavailable": "Derzeit nicht verfügbar",
  "product.lastChecked": "Zuletzt geprüft am {time}",
  "product.leafletOffer": "Prospektangebot",
  "product.promo": "Angebot",

  "alert.reason.price": "Sie erhalten diese E-Mail, weil Sie Preisbenachrichtigungen für dieses Produkt aktiviert haben.",
  "alert.reason.restock": "Sie erhalten diese E-Mail, weil Sie Verfügbarkeitsbenachrichtigungen für dieses Produkt aktiviert haben.",
  "alert.reason.generic": "Sie erhalten diese E-Mail, weil Sie dieses Produkt auf BudgetLife.eu beobachten.",
  "alert.manage": "Benachrichtigungseinstellungen verwalten",

  "test.subject": "BudgetLife.eu-Test-E-Mail",
  "test.heading": "Es funktioniert!",
  "test.intro": "Dies ist eine Test-E-Mail aus Ihrem BudgetLife.eu-Adminbereich. Wenn Sie dies lesen können, funktioniert der E-Mail-Versand.",

  "footer.tagline": "Hilft Ihnen, Produkte und Preise zu entdecken und zu verfolgen.",
  "footer.reason": "Sie erhalten diese E-Mail, weil Sie ein Konto oder eine aktive Benachrichtigung bei BudgetLife.eu haben.",
  "footer.visit": "BudgetLife.eu besuchen",
  "footer.manage": "Benachrichtigungen verwalten",
  "footer.privacy": "Datenschutzerklärung",
  "footer.terms": "Nutzungsbedingungen",
  "footer.support": "Kontakt / Support",
  "footer.productNotice": "Preise und Verfügbarkeit können sich jederzeit ändern; BudgetLife.eu speichert Schnappschüsse zum Zeitpunkt der Erfassung und kann den aktuellen Shop-Preis nicht garantieren.",
};

const fr: Dict = {
  "verify.subject": "Votre code de vérification BudgetLife.eu",
  "verify.heading": "Vérifiez votre adresse e-mail",
  "verify.intro": "Bienvenue sur BudgetLife.eu ! Pour finaliser votre connexion, veuillez utiliser le code de vérification ci-dessous.",
  "verify.expires": "Ce code expire dans {minutes} minutes.",
  "verify.ignore": "Si vous n'avez pas demandé cette vérification, vous pouvez ignorer cet e-mail.",
  "verify.label": "Votre code de vérification",

  "alert.priceDrop.subject": "Baisse de prix : {title}",
  "alert.priceDrop.heading": "Bonne nouvelle ! Le prix a changé.",
  "alert.priceDrop.intro": "L'un des produits que vous suivez sur BudgetLife.eu a changé de prix.",
  "alert.priceDrop.badge": "{pct}% moins cher",
  "alert.priceDrop.saved": "Vous économisez {amount} par rapport au dernier prix enregistré.",
  "alert.priceDrop.cta": "Voir le produit sur BudgetLife.eu",

  "alert.priceUp.subject": "Prix modifié : {title}",
  "alert.priceUp.heading": "Le prix a changé.",
  "alert.priceUp.intro": "L'un des produits que vous suivez sur BudgetLife.eu a changé de prix.",
  "alert.priceUp.badge": "{pct}% plus cher",
  "alert.priceUp.increase": "Le prix a augmenté de {amount} par rapport au dernier prix enregistré.",

  "alert.restock.subject": "De nouveau en stock : {title}",
  "alert.restock.heading": "Il est de nouveau disponible !",
  "alert.restock.intro": "Bonne nouvelle ! Un produit de votre liste BudgetLife.eu est de nouveau disponible.",
  "alert.restock.badge": "En stock",
  "alert.restock.cta": "Voir la disponibilité",

  "alert.onSale.subject": "En promotion : {title}",
  "alert.onSale.heading": "Un produit de votre liste est en promotion.",
  "alert.onSale.intro": "L'un des produits que vous suivez sur BudgetLife.eu a une nouvelle offre.",
  "alert.onSale.badge": "En promotion",
  "alert.onSale.cta": "Voir le produit sur BudgetLife.eu",

  "alert.generic.subject": "Mise à jour d'un produit suivi",
  "alert.generic.heading": "Mise à jour de votre liste",
  "alert.generic.cta": "Voir le produit sur BudgetLife.eu",

  "product.priceNow": "Maintenant",
  "product.priceWas": "Avant",
  "product.priceLabel": "Prix",
  "product.availability": "Disponibilité",
  "product.available": "Disponible",
  "product.unavailable": "Actuellement indisponible",
  "product.lastChecked": "Dernière vérification le {time}",
  "product.leafletOffer": "Offre du catalogue",
  "product.promo": "Offre",

  "alert.reason.price": "Vous recevez cet e-mail car vous avez activé les notifications de prix pour ce produit.",
  "alert.reason.restock": "Vous recevez cet e-mail car vous avez activé les notifications de disponibilité pour ce produit.",
  "alert.reason.generic": "Vous recevez cet e-mail car vous suivez ce produit sur BudgetLife.eu.",
  "alert.manage": "Gérer les préférences de notification",

  "test.subject": "E-mail de test BudgetLife.eu",
  "test.heading": "Cela fonctionne !",
  "test.intro": "Ceci est un e-mail de test depuis votre administration BudgetLife.eu. Si vous pouvez lire ceci, l'envoi d'e-mails fonctionne.",

  "footer.tagline": "Vous aidant à découvrir et suivre produits et prix.",
  "footer.reason": "Vous recevez cet e-mail car vous avez un compte ou une notification active sur BudgetLife.eu.",
  "footer.visit": "Visiter BudgetLife.eu",
  "footer.manage": "Gérer les notifications",
  "footer.privacy": "Politique de confidentialité",
  "footer.terms": "Conditions d'utilisation",
  "footer.support": "Contact / Assistance",
  "footer.productNotice": "Les prix et disponibilités peuvent changer à tout moment ; BudgetLife.eu enregistre des instantanés au moment de la collecte et ne peut garantir le prix actuel du magasin.",
};

const es: Dict = {
  "verify.subject": "Tu código de verificación de BudgetLife.eu",
  "verify.heading": "Verifica tu dirección de correo",
  "verify.intro": "¡Bienvenido a BudgetLife.eu! Para completar tu inicio de sesión, utiliza el código de verificación de abajo.",
  "verify.expires": "Este código caduca en {minutes} minutos.",
  "verify.ignore": "Si no solicitaste esta verificación, puedes ignorar este correo.",
  "verify.label": "Tu código de verificación",

  "alert.priceDrop.subject": "Bajada de precio: {title}",
  "alert.priceDrop.heading": "¡Buenas noticias! El precio ha cambiado.",
  "alert.priceDrop.intro": "Uno de los productos que sigues en BudgetLife.eu ha cambiado de precio.",
  "alert.priceDrop.badge": "{pct}% más barato",
  "alert.priceDrop.saved": "Ahorras {amount} respecto al precio anterior registrado.",
  "alert.priceDrop.cta": "Ver producto en BudgetLife.eu",

  "alert.priceUp.subject": "Precio cambiado: {title}",
  "alert.priceUp.heading": "El precio ha cambiado.",
  "alert.priceUp.intro": "Uno de los productos que sigues en BudgetLife.eu ha cambiado de precio.",
  "alert.priceUp.badge": "{pct}% más caro",
  "alert.priceUp.increase": "El precio ha subido {amount} respecto al precio anterior registrado.",

  "alert.restock.subject": "De nuevo disponible: {title}",
  "alert.restock.heading": "¡Ya está disponible!",
  "alert.restock.intro": "¡Buenas noticias! Un producto de tu lista de seguimiento en BudgetLife.eu vuelve a estar disponible.",
  "alert.restock.badge": "En stock",
  "alert.restock.cta": "Ver disponibilidad",

  "alert.onSale.subject": "En oferta: {title}",
  "alert.onSale.heading": "Un producto de tu lista está en oferta.",
  "alert.onSale.intro": "Uno de los productos que sigues en BudgetLife.eu tiene una nueva oferta.",
  "alert.onSale.badge": "En oferta",
  "alert.onSale.cta": "Ver producto en BudgetLife.eu",

  "alert.generic.subject": "Novedad en un producto que sigues",
  "alert.generic.heading": "Novedades de tu lista de seguimiento",
  "alert.generic.cta": "Ver producto en BudgetLife.eu",

  "product.priceNow": "Ahora",
  "product.priceWas": "Antes",
  "product.priceLabel": "Precio",
  "product.availability": "Disponibilidad",
  "product.available": "Disponible",
  "product.unavailable": "No disponible actualmente",
  "product.lastChecked": "Comprobado por última vez el {time}",
  "product.leafletOffer": "Oferta de folleto",
  "product.promo": "Oferta",

  "alert.reason.price": "Recibes este correo porque activaste las notificaciones de precio para este producto.",
  "alert.reason.restock": "Recibes este correo porque activaste las notificaciones de disponibilidad para este producto.",
  "alert.reason.generic": "Recibes este correo porque sigues este producto en BudgetLife.eu.",
  "alert.manage": "Gestionar preferencias de notificación",

  "test.subject": "Correo de prueba de BudgetLife.eu",
  "test.heading": "¡Funciona!",
  "test.intro": "Este es un correo de prueba desde tu panel de administración de BudgetLife.eu. Si puedes leer esto, el envío de correos funciona.",

  "footer.tagline": "Te ayudamos a descubrir y seguir productos y precios.",
  "footer.reason": "Recibes este correo porque tienes una cuenta o una notificación activa en BudgetLife.eu.",
  "footer.visit": "Visitar BudgetLife.eu",
  "footer.manage": "Gestionar notificaciones",
  "footer.privacy": "Política de privacidad",
  "footer.terms": "Términos del servicio",
  "footer.support": "Contacto / Soporte",
  "footer.productNotice": "Los precios y la disponibilidad pueden cambiar en cualquier momento; BudgetLife.eu registra instantáneas en el momento del rastreo y no puede garantizar el precio actual de la tienda.",
};

const it: Dict = {
  "verify.subject": "Il tuo codice di verifica BudgetLife.eu",
  "verify.heading": "Verifica il tuo indirizzo email",
  "verify.intro": "Benvenuto su BudgetLife.eu! Per completare l'accesso, utilizza il codice di verifica qui sotto.",
  "verify.expires": "Questo codice scade tra {minutes} minuti.",
  "verify.ignore": "Se non hai richiesto questa verifica, puoi ignorare questa email.",
  "verify.label": "Il tuo codice di verifica",

  "alert.priceDrop.subject": "Prezzo ridotto: {title}",
  "alert.priceDrop.heading": "Buone notizie! Il prezzo è cambiato.",
  "alert.priceDrop.intro": "Uno dei prodotti che segui su BudgetLife.eu è cambiato di prezzo.",
  "alert.priceDrop.badge": "{pct}% più economico",
  "alert.priceDrop.saved": "Risparmi {amount} rispetto al prezzo precedente registrato.",
  "alert.priceDrop.cta": "Vedi il prodotto su BudgetLife.eu",

  "alert.priceUp.subject": "Prezzo modificato: {title}",
  "alert.priceUp.heading": "Il prezzo è cambiato.",
  "alert.priceUp.intro": "Uno dei prodotti che segui su BudgetLife.eu è cambiato di prezzo.",
  "alert.priceUp.badge": "{pct}% più caro",
  "alert.priceUp.increase": "Il prezzo è aumentato di {amount} rispetto al prezzo precedente registrato.",

  "alert.restock.subject": "Di nuovo disponibile: {title}",
  "alert.restock.heading": "È di nuovo disponibile!",
  "alert.restock.intro": "Buone notizie! Un prodotto nella tua lista BudgetLife.eu è di nuovo disponibile.",
  "alert.restock.badge": "Disponibile",
  "alert.restock.cta": "Vedi la disponibilità",

  "alert.onSale.subject": "In offerta: {title}",
  "alert.onSale.heading": "Un prodotto della tua lista è in offerta.",
  "alert.onSale.intro": "Uno dei prodotti che segui su BudgetLife.eu ha una nuova offerta.",
  "alert.onSale.badge": "In offerta",
  "alert.onSale.cta": "Vedi il prodotto su BudgetLife.eu",

  "alert.generic.subject": "Aggiornamento su un prodotto che segui",
  "alert.generic.heading": "Aggiornamento della tua lista",
  "alert.generic.cta": "Vedi il prodotto su BudgetLife.eu",

  "product.priceNow": "Ora",
  "product.priceWas": "Prima",
  "product.priceLabel": "Prezzo",
  "product.availability": "Disponibilità",
  "product.available": "Disponibile",
  "product.unavailable": "Al momento non disponibile",
  "product.lastChecked": "Ultimo controllo il {time}",
  "product.leafletOffer": "Offerta volantino",
  "product.promo": "Offerta",

  "alert.reason.price": "Ricevi questa email perché hai attivato le notifiche di prezzo per questo prodotto.",
  "alert.reason.restock": "Ricevi questa email perché hai attivato le notifiche di disponibilità per questo prodotto.",
  "alert.reason.generic": "Ricevi questa email perché segui questo prodotto su BudgetLife.eu.",
  "alert.manage": "Gestisci le preferenze di notifica",

  "test.subject": "Email di prova BudgetLife.eu",
  "test.heading": "Funziona!",
  "test.intro": "Questa è un'email di prova dalla tua amministrazione BudgetLife.eu. Se puoi leggere questo, l'invio delle email funziona.",

  "footer.tagline": "Ti aiutiamo a scoprire e monitorare prodotti e prezzi.",
  "footer.reason": "Ricevi questa email perché hai un account o una notifica attiva su BudgetLife.eu.",
  "footer.visit": "Visita BudgetLife.eu",
  "footer.manage": "Gestisci le notifiche",
  "footer.privacy": "Informativa sulla privacy",
  "footer.terms": "Termini di servizio",
  "footer.support": "Contatto / Assistenza",
  "footer.productNotice": "Prezzi e disponibilità possono cambiare in qualsiasi momento; BudgetLife.eu registra istantanee al momento della raccolta e non può garantire il prezzo attuale del negozio.",
};

const nl: Dict = {
  "verify.subject": "Je BudgetLife.eu-verificatiecode",
  "verify.heading": "Bevestig je e-mailadres",
  "verify.intro": "Welkom bij BudgetLife.eu! Gebruik de verificatiecode hieronder om je aanmelding te voltooien.",
  "verify.expires": "Deze code verloopt over {minutes} minuten.",
  "verify.ignore": "Heb je deze verificatie niet aangevraagd? Dan kun je deze e-mail negeren.",
  "verify.label": "Je verificatiecode",

  "alert.priceDrop.subject": "Prijsverlaging: {title}",
  "alert.priceDrop.heading": "Goed nieuws! De prijs is veranderd.",
  "alert.priceDrop.intro": "Eén van de producten die je op BudgetLife.eu volgt, is van prijs veranderd.",
  "alert.priceDrop.badge": "{pct}% goedkoper",
  "alert.priceDrop.saved": "Je bespaart {amount} ten opzichte van de eerder geregistreerde prijs.",
  "alert.priceDrop.cta": "Product bekijken op BudgetLife.eu",

  "alert.priceUp.subject": "Prijs gewijzigd: {title}",
  "alert.priceUp.heading": "De prijs is veranderd.",
  "alert.priceUp.intro": "Eén van de producten die je op BudgetLife.eu volgt, is van prijs veranderd.",
  "alert.priceUp.badge": "{pct}% duurder",
  "alert.priceUp.increase": "De prijs is {amount} gestegen ten opzichte van de eerder geregistreerde prijs.",

  "alert.restock.subject": "Weer op voorraad: {title}",
  "alert.restock.heading": "Het is weer verkrijgbaar!",
  "alert.restock.intro": "Goed nieuws! Een product op je BudgetLife.eu-volglijst is weer verkrijgbaar.",
  "alert.restock.badge": "Op voorraad",
  "alert.restock.cta": "Beschikbaarheid bekijken",

  "alert.onSale.subject": "In de aanbieding: {title}",
  "alert.onSale.heading": "Een product op je volglijst is in de aanbieding.",
  "alert.onSale.intro": "Eén van de producten die je op BudgetLife.eu volgt, heeft een nieuwe aanbieding.",
  "alert.onSale.badge": "In de aanbieding",
  "alert.onSale.cta": "Product bekijken op BudgetLife.eu",

  "alert.generic.subject": "Update over een product dat je volgt",
  "alert.generic.heading": "Update van je volglijst",
  "alert.generic.cta": "Product bekijken op BudgetLife.eu",

  "product.priceNow": "Nu",
  "product.priceWas": "Eerder",
  "product.priceLabel": "Prijs",
  "product.availability": "Beschikbaarheid",
  "product.available": "Beschikbaar",
  "product.unavailable": "Momenteel niet verkrijgbaar",
  "product.lastChecked": "Laatst gecontroleerd op {time}",
  "product.leafletOffer": "Folderaanbieding",
  "product.promo": "Aanbieding",

  "alert.reason.price": "Je ontvangt deze e-mail omdat je prijsmeldingen voor dit product hebt ingeschakeld.",
  "alert.reason.restock": "Je ontvangt deze e-mail omdat je beschikbaarheidsmeldingen voor dit product hebt ingeschakeld.",
  "alert.reason.generic": "Je ontvangt deze e-mail omdat je dit product op BudgetLife.eu volgt.",
  "alert.manage": "Meldingsvoorkeuren beheren",

  "test.subject": "BudgetLife.eu-testmail",
  "test.heading": "Het werkt!",
  "test.intro": "Dit is een testmail vanuit je BudgetLife.eu-beheeromgeving. Als je dit kunt lezen, werkt het versturen van e-mail.",

  "footer.tagline": "Helpt je producten en prijzen te ontdekken en volgen.",
  "footer.reason": "Je ontvangt deze e-mail omdat je een account of actieve melding op BudgetLife.eu hebt.",
  "footer.visit": "BudgetLife.eu bezoeken",
  "footer.manage": "Meldingen beheren",
  "footer.privacy": "Privacybeleid",
  "footer.terms": "Servicevoorwaarden",
  "footer.support": "Contact / Ondersteuning",
  "footer.productNotice": "Prijzen en beschikbaarheid kunnen op elk moment veranderen; BudgetLife.eu legt momentopnames vast ten tijde van het crawlen en kan de huidige winkelprijs niet garanderen.",
};

const pl: Dict = {
  "verify.subject": "Twój kod weryfikacyjny BudgetLife.eu",
  "verify.heading": "Zweryfikuj swój adres e-mail",
  "verify.intro": "Witamy w BudgetLife.eu! Aby dokończyć logowanie, użyj poniższego kodu weryfikacyjnego.",
  "verify.expires": "Ten kod wygasa za {minutes} minut.",
  "verify.ignore": "Jeśli nie prosiłeś(-aś) o tę weryfikację, możesz zignorować tę wiadomość.",
  "verify.label": "Twój kod weryfikacyjny",

  "alert.priceDrop.subject": "Spadek ceny: {title}",
  "alert.priceDrop.heading": "Dobra wiadomość! Cena się zmieniła.",
  "alert.priceDrop.intro": "Jeden z obserwowanych przez Ciebie produktów na BudgetLife.eu zmienił cenę.",
  "alert.priceDrop.badge": "{pct}% taniej",
  "alert.priceDrop.saved": "Oszczędzasz {amount} względem poprzedniej zarejestrowanej ceny.",
  "alert.priceDrop.cta": "Zobacz produkt na BudgetLife.eu",

  "alert.priceUp.subject": "Zmiana ceny: {title}",
  "alert.priceUp.heading": "Cena się zmieniła.",
  "alert.priceUp.intro": "Jeden z obserwowanych przez Ciebie produktów na BudgetLife.eu zmienił cenę.",
  "alert.priceUp.badge": "{pct}% drożej",
  "alert.priceUp.increase": "Cena wzrosła o {amount} względem poprzedniej zarejestrowanej ceny.",

  "alert.restock.subject": "Ponownie dostępny: {title}",
  "alert.restock.heading": "Jest znowu dostępny!",
  "alert.restock.intro": "Dobra wiadomość! Produkt z Twojej listy obserwowanych na BudgetLife.eu jest znowu dostępny.",
  "alert.restock.badge": "W magazynie",
  "alert.restock.cta": "Sprawdź dostępność",

  "alert.onSale.subject": "W promocji: {title}",
  "alert.onSale.heading": "Produkt z Twojej listy jest w promocji.",
  "alert.onSale.intro": "Jeden z obserwowanych przez Ciebie produktów na BudgetLife.eu ma nową ofertę.",
  "alert.onSale.badge": "W promocji",
  "alert.onSale.cta": "Zobacz produkt na BudgetLife.eu",

  "alert.generic.subject": "Aktualizacja obserwowanego produktu",
  "alert.generic.heading": "Aktualizacja Twojej listy",
  "alert.generic.cta": "Zobacz produkt na BudgetLife.eu",

  "product.priceNow": "Teraz",
  "product.priceWas": "Wcześniej",
  "product.priceLabel": "Cena",
  "product.availability": "Dostępność",
  "product.available": "Dostępny",
  "product.unavailable": "Obecnie niedostępny",
  "product.lastChecked": "Ostatnio sprawdzono {time}",
  "product.leafletOffer": "Oferta z gazetki",
  "product.promo": "Oferta",

  "alert.reason.price": "Otrzymujesz tę wiadomość, ponieważ włączyłeś(-aś) powiadomienia o cenach tego produktu.",
  "alert.reason.restock": "Otrzymujesz tę wiadomość, ponieważ włączyłeś(-aś) powiadomienia o dostępności tego produktu.",
  "alert.reason.generic": "Otrzymujesz tę wiadomość, ponieważ obserwujesz ten produkt na BudgetLife.eu.",
  "alert.manage": "Zarządzaj powiadomieniami",

  "test.subject": "Wiadomość testowa BudgetLife.eu",
  "test.heading": "Działa!",
  "test.intro": "To wiadomość testowa z panelu administratora BudgetLife.eu. Jeśli możesz to przeczytać, wysyłanie e-maili działa.",

  "footer.tagline": "Pomagamy odkrywać i śledzić produkty i ceny.",
  "footer.reason": "Otrzymujesz tę wiadomość, ponieważ masz konto lub aktywne powiadomienie na BudgetLife.eu.",
  "footer.visit": "Odwiedź BudgetLife.eu",
  "footer.manage": "Zarządzaj powiadomieniami",
  "footer.privacy": "Polityka prywatności",
  "footer.terms": "Regulamin",
  "footer.support": "Kontakt / Wsparcie",
  "footer.productNotice": "Ceny i dostępność mogą się zmienić w każdej chwili; BudgetLife.eu zapisuje migawki w momencie pobrania i nie może zagwarantować aktualnej ceny sklepu.",
};

export const DICTS: Record<string, Dict> = { en, pt, de, fr, es, it, nl, pl };

export const EMAIL_LANGS = Object.keys(DICTS);

const LOCALES: Record<string, string> = {
  en: "en-IE", pt: "pt-PT", de: "de-DE", fr: "fr-FR",
  es: "es-ES", it: "it-IT", nl: "nl-NL", pl: "pl-PL",
};

export function resolveLang(lang: string | null | undefined): string {
  const l = (lang || "").toLowerCase().trim();
  return DICTS[l] ? l : "en";
}

export function t(lang: string | null | undefined, key: string, vars?: Vars): string {
  const dict = DICTS[resolveLang(lang)] ?? en;
  let s = dict[key] ?? en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  }
  return s;
}

export function localeFor(lang: string | null | undefined): string {
  return LOCALES[resolveLang(lang)] ?? "en-IE";
}

// Money in the listing's own currency, formatted per the email locale
// (e.g. pt-PT: "69,99 €", de-DE: "69,99 €", pl-PL: "69,99 zł"). Falls back to
// a plain "69.99 EUR" rendering when Intl rejects the currency code.
export function formatMoney(amount: number, currency: string | null | undefined, lang: string | null | undefined): string {
  const cur = (currency || "EUR").toUpperCase().slice(0, 3);
  try {
    return new Intl.NumberFormat(localeFor(lang), { style: "currency", currency: cur }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${cur}`;
  }
}

export function formatEmailDate(d: Date | string | number | null | undefined, lang: string | null | undefined): string {
  if (!d) return "";
  const date = d instanceof Date ? d : new Date(d);
  if (isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(localeFor(lang), { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toISOString();
  }
}

// Localised region name from an ISO-3166 alpha-2 code ("PT" -> "Portugal" /
// "Portugália"). Falls back to the raw code when Intl has no name for it.
export function countryName(code: string | null | undefined, lang: string | null | undefined): string {
  const cc = (code || "").toUpperCase().trim();
  if (!/^[A-Z]{2}$/.test(cc)) return "";
  try {
    return new Intl.DisplayNames([localeFor(lang)], { type: "region" }).of(cc) || cc;
  } catch {
    return cc;
  }
}
