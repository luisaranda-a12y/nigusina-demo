// A preview must explicitly opt into an isolated, branch-specific project.
module.exports = function handler(req, res) {
  const env = process.env;
  const preview = env.VERCEL_ENV !== "production";
  const url = preview ? env.QA_SUPABASE_URL : env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = preview
    ? env.QA_SUPABASE_PUBLISHABLE_KEY
    : env.SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  res.setHeader("Cache-Control", "no-store");
  if (
    !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) ||
    !/^sb_publishable_[\w-]+$/.test(anonKey) ||
    (preview && url === "https://nkigsojybikbjomniqlo.supabase.co")
  ) {
    return res.status(200).json({ configured: false, preview });
  }
  return res.status(200).json({ configured: true, preview, url, anonKey });
};
