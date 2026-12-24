import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { emailAllowed } from "@/lib/env";
import { ensureWorkspace } from "@/lib/seed";

type CookieToSet = { name: string; value: string; options: CookieOptions };

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const origin = url.origin;

  const redirect = (path: string, cookiesToSet: CookieToSet[] = []) => {
    const response = NextResponse.redirect(`${origin}${path}`);
    for (const { name, value, options } of cookiesToSet) {
      response.cookies.set(name, value, options);
    }
    return response;
  };

  if (!code) {
    return redirect("/?auth=error");
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) {
    return redirect("/?auth=error");
  }

  const cookiesToSet: CookieToSet[] = [];
  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(incoming: CookieToSet[]) {
        incoming.forEach((cookie) => {
          request.cookies.set(cookie.name, cookie.value);
          cookiesToSet.push(cookie);
        });
      },
    },
  });

  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user || !emailAllowed(data.user.email)) {
    await supabase.auth.signOut();
    return redirect("/?auth=error", cookiesToSet);
  }

  try {
    await ensureWorkspace(supabase, data.user);
  } catch {
    return redirect("/?auth=error", cookiesToSet);
  }

  return redirect("/?signedin=1", cookiesToSet);
}
