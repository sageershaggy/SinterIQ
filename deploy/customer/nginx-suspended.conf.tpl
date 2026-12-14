server {
    listen 80;
    listen [::]:80;
    server_name @DOMAIN@;

    server_tokens off;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
        try_files $uri =404;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name @DOMAIN@;

    server_tokens off;

    ssl_certificate /etc/letsencrypt/live/@DOMAIN@/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/@DOMAIN@/privkey.pem;

    location / {
        default_type text/html;
        add_header Cache-Control "no-store" always;
        add_header Retry-After 86400 always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-Frame-Options "DENY" always;
        return 503 '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Workspace Suspended - @CUSTOMER_NAME@</title><style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}main{max-width:480px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,.06)}h1{margin:0 0 12px;font-size:1.25rem}p{margin:0 0 12px;line-height:1.5;color:#334155}a{color:#0f172a}</style></head><body><main><h1>Workspace temporarily unavailable</h1><p>The workspace for <strong>@CUSTOMER_NAME@</strong> is currently suspended.</p><p>If you believe this is a mistake or need assistance, please contact <a href="mailto:@SUPPORT_EMAIL@">@SUPPORT_EMAIL@</a>.</p></main></body></html>';
    }
}
