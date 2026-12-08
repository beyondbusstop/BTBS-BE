// Sign-up guard against throwaway inboxes: known disposable / temporary email
// domains, and Gmail addresses with a "+tag" (temporary-Gmail services hand
// out tagged variants of one shared inbox). Existing accounts can still log in.

const DISPOSABLE_DOMAINS = new Set([
    "10minutemail.com", "10minutemail.net", "10minemail.com", "20minutemail.com", "30minutemail.com",
    "33mail.com", "anonaddy.me", "burnermail.io", "byom.de", "chacuo.net", "cock.li",
    "crazymailing.com", "cs.email", "dispostable.com", "disposablemail.com", "dropmail.me",
    "emailfake.com", "emailondeck.com", "emailtemporanea.com", "emailtemporanea.net", "emltmp.com",
    "fakeinbox.com", "fakemail.net", "fakemailgenerator.com", "fexbox.org", "firemailbox.club",
    "getairmail.com", "getnada.com", "gmailnator.com", "grr.la", "guerrillamail.biz",
    "guerrillamail.com", "guerrillamail.de", "guerrillamail.info", "guerrillamail.net", "guerrillamail.org",
    "guerrillamailblock.com", "harakirimail.com", "inboxbear.com", "inboxkitten.com", "incognitomail.org",
    "jetable.org", "kurzepost.de", "linshiyouxiang.net", "luxusmail.org", "mail.tm",
    "mail-temp.com", "mail7.io", "maildrop.cc", "mailcatch.com", "maildax.com",
    "mailinator.com", "mailinator.net", "mailinator2.com", "mailnesia.com", "mailpoof.com",
    "mailsac.com", "mailtemp.net", "mailtothis.com", "mintemail.com", "moakt.com",
    "mohmal.com", "mvrht.net", "my10minutemail.com", "mytemp.email", "mytrashmail.com",
    "nada.email", "nwytg.net", "owlymail.com", "pokemail.net", "rootfest.net",
    "sharklasers.com", "smailpro.com", "spam4.me", "spambox.us", "spamgourmet.com",
    "spamex.com", "tafmail.com", "temp-mail.io", "temp-mail.org", "tempail.com",
    "tempinbox.com", "tempmail.com", "tempmail.dev", "tempmail.net", "tempmail.plus",
    "tempmailo.com", "tempmailaddress.com", "tempr.email", "temporary-mail.net", "throwawaymail.com",
    "tmail.ws", "tmailor.com", "tmpmail.net", "tmpmail.org", "trash-mail.com",
    "trashmail.com", "trashmail.de", "trashmail.net", "trbvm.com", "wegwerfmail.de",
    "yopmail.com", "yopmail.fr", "yopmail.net", "zetmail.com", "emailnator.com",
    "tempgmail.com", "gmailtemp.com", "fakegmail.net", "1secmail.com", "1secmail.net",
    "1secmail.org", "dcctb.com", "kzccv.com", "qiott.com", "wuuvo.com", "icznn.com",
    "ezztt.com", "vjuum.com", "laafd.com", "txcct.com", "rteet.com", "dpptd.com",
]);

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/** True for addresses BTBS doesn't accept at sign-up. */
export const isTemporaryEmail = (email: string): boolean => {
    const [local = "", rawDomain = ""] = email.trim().toLowerCase().split("@");
    const domain = rawDomain.replace(/\.+$/, "");
    if (!domain) return false;

    if (GMAIL_DOMAINS.has(domain) && local.includes("+")) return true;

    // Match the domain and any parent (e.g. foo.mailinator.com)
    const parts = domain.split(".");
    for (let i = 0; i < parts.length - 1; i++) {
        if (DISPOSABLE_DOMAINS.has(parts.slice(i).join("."))) return true;
    }
    return false;
};

export const TEMPORARY_EMAIL_MESSAGE = "Please use a permanent email address. Temporary or disposable emails can't be used to sign up.";
