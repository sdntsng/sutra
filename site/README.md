# Sutra landing page (`usesutra.app`)

Static single-page site with zero build step and zero external dependencies.

## Deploy on Cloudflare Pages

1. Register `usesutra.app` in Cloudflare Registrar.
2. In Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → pick `sdntsng/sutra`.
3. Configure:
   - Production branch: `main`
   - Build command: *(leave blank)*
   - Build output directory: `site`
4. Under **Custom domains**, attach `usesutra.app` (Cloudflare adds the DNS record and HTTPS cert automatically).
