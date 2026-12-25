import { NextResponse } from "next/server";
import { z } from "zod";
import { matchAccount } from "@/lib/account-alias";
import { currentUser } from "@/lib/auth-user";
import { getFxCache } from "@/lib/fx";
import { londonToday } from "@/lib/london-date";
import { convertGbpToInr } from "@/lib/money";
import { mapAccount, mapTransaction } from "@/lib/workspace";

const Patch = z.object({
  id: z.string().uuid(),
  paid: z.boolean(),
});

type BankAccount = {
  id: string;
  kind: string;
  currency: string;
  name: string;
  balance_minor: number;
  include_in_safe_spend: boolean;
};

async function loadAccounts(
  supabase: NonNullable<Awaited<ReturnType<typeof currentUser>>["supabase"]>,
  userId: string,
) {
  const { data, error } = await supabase
    .from("accounts")
    .select("*")
    .eq("user_id", userId)
    .eq("archived", false);
  if (error) throw error;
  return (data ?? []) as BankAccount[];
}

function wageAccount(accounts: BankAccount[]) {
  return matchAccount(accounts, "acc_revolut") || matchAccount(accounts, "acc_uk_bank");
}

export async function PATCH(req: Request) {
  const { supabase, user } = await currentUser();
  if (!supabase || !user) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const parsed = Patch.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });
  }

  const { data: shift, error: shiftError } = await supabase
    .from("shifts")
    .select("*")
    .eq("id", parsed.data.id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (shiftError || !shift) {
    return NextResponse.json({ ok: false, error: "missing" }, { status: 404 });
  }

  if (shift.paid === parsed.data.paid) {
    const accounts = await loadAccounts(supabase, user.id);
    return NextResponse.json({
      ok: true,
      mode: "live",
      shift: { id: shift.id, paid: shift.paid },
      accounts: accounts.map(mapAccount),
    });
  }

  const accounts = await loadAccounts(supabase, user.id);
  const account = wageAccount(accounts);
  if (!account) {
    return NextResponse.json({ ok: false, error: "account" }, { status: 400 });
  }

  const amount = Number(shift.expected_gross_minor) || 0;
  const fx = getFxCache();
  let transaction = null;

  if (parsed.data.paid) {
    const { data: row, error: insertError } = await supabase
      .from("transactions")
      .insert({
        user_id: user.id,
        type: "income",
        status: "posted",
        account_id: account.id,
        amount_minor: amount,
        currency: "GBP",
        rate_used: fx.gbp_in_inr,
        rate_source: fx.source,
        amount_inr_minor: convertGbpToInr(amount, fx.gbp_in_inr),
        category_id: "misc",
        merchant: "Love Desserts",
        note: "Wages",
        occurred_at: `${londonToday()}T12:00:00.000Z`,
        shift_id: shift.id,
        created_via: "work",
      })
      .select()
      .single();
    if (insertError || !row) {
      return NextResponse.json({ ok: false, error: "write_failed" }, { status: 500 });
    }
    const { error: balanceError } = await supabase
      .from("accounts")
      .update({ balance_minor: account.balance_minor + amount })
      .eq("id", account.id)
      .eq("user_id", user.id);
    if (balanceError) {
      await supabase.from("transactions").delete().eq("id", row.id).eq("user_id", user.id);
      return NextResponse.json({ ok: false, error: "write_failed" }, { status: 500 });
    }
    await supabase
      .from("shifts")
      .update({ paid: true, income_transaction_id: row.id })
      .eq("id", shift.id)
      .eq("user_id", user.id);
    transaction = mapTransaction(row);
  } else {
    const incomeId = shift.income_transaction_id as string | null;
    if (incomeId) {
      const { data: existing } = await supabase
        .from("transactions")
        .select("*")
        .eq("id", incomeId)
        .eq("user_id", user.id)
        .maybeSingle();
      if (existing) {
        const payAccount = accounts.find((row) => row.id === existing.account_id) || account;
        await supabase
          .from("accounts")
          .update({ balance_minor: payAccount.balance_minor - existing.amount_minor })
          .eq("id", payAccount.id)
          .eq("user_id", user.id);
        await supabase.from("transactions").delete().eq("id", existing.id).eq("user_id", user.id);
      }
    }
    await supabase
      .from("shifts")
      .update({ paid: false, income_transaction_id: null })
      .eq("id", shift.id)
      .eq("user_id", user.id);
  }

  const nextAccounts = await loadAccounts(supabase, user.id);
  return NextResponse.json({
    ok: true,
    mode: "live",
    shift: { id: shift.id, paid: parsed.data.paid },
    transaction,
    removedTransactionId: parsed.data.paid ? null : shift.income_transaction_id,
    accounts: nextAccounts.map(mapAccount),
  });
}
