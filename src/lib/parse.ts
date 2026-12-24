export type ParseKind = "question" | "shift" | "loan" | "expense" | "income";

export type ParseResult =
  | { ok: false; reason: "empty" | "nomatch"; echo?: string }
  | {
      ok: true;
      kind: ParseKind;
      route: string;
      draft: Record<string, unknown>;
      echo: string;
      via?: "rules";
    };

const MERCHANTS: Record<string, { merchant: string; category: string; account: string }> = {
  lidl: { merchant: "Lidl", category: "groceries", account: "acc_cash_gbp" },
  tesco: { merchant: "Tesco Express", category: "groceries", account: "acc_cash_gbp" },
  aldi: { merchant: "Aldi", category: "groceries", account: "acc_cash_gbp" },
  greggs: { merchant: "Greggs", category: "eatingout", account: "acc_cash_gbp" },
  bus: { merchant: "Bus — Nottingham City Transport", category: "transport", account: "acc_forex" },
  tram: { merchant: "Tram", category: "transport", account: "acc_forex" },
  transport: { merchant: "Transport", category: "transport", account: "acc_forex" },
  laundry: { merchant: "Laundry", category: "laundry", account: "acc_cash_gbp" },
  boots: { merchant: "Boots", category: "misc", account: "acc_forex" },
};

const ACCOUNT_WORDS: Record<string, string> = {
  cash: "acc_cash_gbp",
  card: "acc_forex",
  forex: "acc_forex",
  bank: "acc_uk_bank",
  revolut: "acc_revolut",
};

const CATEGORY_WORDS: Record<string, string> = {
  groceries: "groceries",
  grocery: "groceries",
  food: "groceries",
  transport: "transport",
  travel: "transport",
  bus: "transport",
  phone: "phone",
  laundry: "laundry",
  eating: "eatingout",
  university: "university",
};

const clean = (s: string) =>
  s.toLowerCase().replace(/[£]/g, " £ ").replace(/[.,!?]+$/, "").replace(/\s+/g, " ").trim();

const pence = (n: string) => Math.round(parseFloat(n) * 100);

function lookup(word: string | undefined) {
  if (!word) return null;
  const key = Object.keys(MERCHANTS).find((k) => word.includes(k));
  return key ? MERCHANTS[key] : null;
}

function titleCase(s: string) {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

function wageMerchant(blob: string) {
  if (/love\s*-?\s*dessert/.test(blob)) return "Love Desserts";
  if (/wage|salary|payday/.test(blob)) return "Wages";
  return null;
}

function incomeResult(text: string, amount: string, merchant: string, acctWord?: string): ParseResult {
  return {
    ok: true,
    kind: "income",
    route: "/transactions",
    draft: {
      amount: pence(amount),
      merchant,
      category: "misc",
      accountId: (acctWord && ACCOUNT_WORDS[acctWord]) || "acc_revolut",
      note: "Wages",
      type: "income",
    },
    echo: text,
  };
}

export function parseCommand(text: string): ParseResult {
  const t = clean(text);
  if (!t) return { ok: false, reason: "empty" };

  let m = t.match(/^how much (?:did i |have i )?(?:spen[dt] )?on ([a-z ]+?)(?: this (week|month))?$/);
  if (m?.[1]) {
    const cat = CATEGORY_WORDS[m[1].trim().split(" ")[0] ?? ""] || m[1].trim();
    return { ok: true, kind: "question", route: "/dashboard", draft: { category: cat, period: m[2] || "month" }, echo: text };
  }

  m = t.match(/^worked ([\d.]+) ?(?:hours?|hrs?|h)(?: (today|yesterday))?/);
  if (m?.[1]) {
    return {
      ok: true,
      kind: "shift",
      route: "/work",
      draft: { minutes: Math.round(parseFloat(m[1]) * 60), when: m[2] || "today" },
      echo: text,
    };
  }

  m = t.match(/^(?:received|got|earned|got paid|was paid) (?:£ )?([\d.]+)/);
  if (m?.[1]) {
    const acctWord = t.match(/\b(cash|card|forex|bank|revolut)\b/)?.[1];
    return incomeResult(text, m[1], wageMerchant(t) || "Love Desserts", acctWord);
  }

  m = t.match(/^(canara|bank)?\s*disbursed ([\d,]+) (?:rupees|inr|rs)(?: (?:toward|towards|for) (.+))?$/);
  if (m?.[2]) {
    return {
      ok: true,
      kind: "loan",
      route: "/loans",
      draft: {
        amount: Math.round(parseFloat(m[2].replace(/,/g, "")) * 100),
        purpose: m[3] ? titleCase(m[3]) : "General",
      },
      echo: text,
    };
  }

  m = t.match(
    /^(?:paid|spent|spend) (?:£ )?([\d.]+) ?(?:pounds?|quid|£)? ?(cash|card|forex|bank)?(?: at ([a-z' ]+?))?(?: (?:for|on) (.+))?$/,
  );
  if (m?.[1]) {
    const amt = m[1];
    const acctWord = m[2];
    const at = m[3];
    const forWhat = m[4];
    const wage = wageMerchant(t);
    if (wage) return incomeResult(text, amt, wage, acctWord);
    const hit = lookup(at) || lookup(forWhat);
    const category = hit?.category || (forWhat && CATEGORY_WORDS[forWhat.trim().split(" ")[0] ?? ""]) || "misc";
    const merchant = at ? titleCase(at.trim()) : hit?.merchant || (forWhat ? titleCase(forWhat) : "Unlabelled");
    return {
      ok: true,
      kind: "expense",
      route: "/transactions",
      draft: {
        amount: pence(amt),
        merchant: hit && at ? hit.merchant : merchant,
        category,
        accountId: (acctWord && ACCOUNT_WORDS[acctWord]) || hit?.account || "acc_forex",
        note: at && forWhat ? titleCase(forWhat) : "",
      },
      echo: text,
    };
  }

  m = t.match(/^(?:£ )?([\d]+(?:\.[\d]{1,2})?) ([a-z' ]+?)(?: (cash|card|forex|bank))?$/);
  if (m?.[1] && m[2]) {
    const amt = m[1];
    const word = m[2];
    const acctWord = m[3];
    const hit = lookup(word);
    const wage = wageMerchant(word) || wageMerchant(t);
    if (wage) return incomeResult(text, amt, wage, acctWord);
    return {
      ok: true,
      kind: "expense",
      via: "rules",
      route: "/transactions",
      draft: {
        amount: pence(amt),
        merchant: hit?.merchant || titleCase(word.trim()),
        category: hit?.category || CATEGORY_WORDS[word.trim().split(" ")[0] ?? ""] || "misc",
        accountId: (acctWord && ACCOUNT_WORDS[acctWord]) || hit?.account || "acc_cash_gbp",
        note: "",
      },
      echo: text,
    };
  }

  return { ok: false, reason: "nomatch", echo: text };
}
