import fs from 'fs';
import path from 'path';
import { parseEnv } from 'util';
import { defineConfig, loadEnv, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function readEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  try {
    return parseEnv(fs.readFileSync(filePath, 'utf-8')) as Record<string, string>;
  } catch {
    return {};
  }
}

function localServerlessPlugin(mode: string): Plugin {
  const syncLocalEnv = () => {
    const loaded = loadEnv(mode, '.', '');
    const envFiles = [
      '.env',
      '.env.local',
      `.env.${mode}`,
      `.env.${mode}.local`,
    ].reduce<Record<string, string>>((acc, file) => {
      Object.assign(acc, readEnvFile(path.resolve('.', file)));
      return acc;
    }, {});
    // File values override stale in-memory process.env when .env changes under a running Vite server
    Object.assign(process.env, loaded, envFiles);
  };

  return {
    name: 'local-serverless-api',
    configureServer(server) {
      // Inject server-only env variables into process.env for local handlers
      syncLocalEnv();

      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) {
          return next();
        }
        // Refresh .env values so edits like SARVAM_APP_VERSION=auto apply right away locally
        syncLocalEnv();

        const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const pathname = urlObj.pathname;

        let handlerModule: any = null;
        if (pathname === '/api/upload-s3') {
          handlerModule = await import('./api/upload-s3.js');
        } else if (pathname === '/api/send-email') {
          handlerModule = await import('./api/send-email.js');
        } else if (pathname === '/api/s3-manage') {
          handlerModule = await import('./api/s3-manage.js');
        } else if (pathname === '/api/tts-polly') {
          handlerModule = await import('./api/tts-polly.js');
        } else if (pathname === '/api/livekit-token') {
          handlerModule = await import('./api/livekit-token.js');
        } else if (pathname === '/api/assemblyai-token') {
          handlerModule = await import('./api/assemblyai-token.js');
        } else if (pathname === '/api/jobs' || pathname.startsWith('/api/jobs/') || pathname === '/api/jobs/receive') {
          handlerModule = await import('./api/jobs.js');
        } else if (pathname === '/api/bedrock' || pathname === '/api/ai') {
          handlerModule = await import('./api/bedrock.js');
        } else if (pathname === '/api/deepgram' || pathname === '/api/deepgram-tts' || pathname === '/api/deepgram-transcribe') {
          handlerModule = await import('./api/deepgram.js');
        } else if (
          pathname.startsWith('/api/ai-screening') ||
          /^\/api\/candidates\/[^/]+\/ai-screenings$/.test(pathname)
        ) {
          handlerModule = await import('./api/ai-screening.js');
        }

        if (!handlerModule || !handlerModule.default) {
          return next();
        }

        // Helper response methods for Express/Vercel compat
        (res as any).status = function (code: number) {
          this.statusCode = code;
          return this;
        };
        (res as any).json = function (data: any) {
          this.setHeader('Content-Type', 'application/json');
          this.end(JSON.stringify(data));
          return this;
        };
        (res as any).send = function (data: any) {
          if (Buffer.isBuffer(data)) {
            this.end(data);
          } else if (typeof data === 'object') {
            this.setHeader('Content-Type', 'application/json');
            this.end(JSON.stringify(data));
          } else {
            this.end(String(data));
          }
          return this;
        };

        // Parse JSON body for POST/PUT/PATCH requests while preserving rawBuffer for HMAC webhooks
        let body: any = {};
        let rawBody: Buffer | undefined;
        if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE') {
          try {
            const chunks: Buffer[] = [];
            for await (const chunk of req) {
              chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
            }
            rawBody = Buffer.concat(chunks);
            const rawStr = rawBody.toString('utf-8');
            if (rawStr) {
              body = JSON.parse(rawStr);
            }
          } catch (e) {
            body = {};
          }
        }

        const customReq = Object.assign(req, {
          body,
          rawBody,
          query: Object.fromEntries(urlObj.searchParams.entries())
        });

        try {
          await handlerModule.default(customReq, res);
        } catch (handlerErr: any) {
          console.error('[Local Serverless Handler Error]:', handlerErr);
          if (!res.writableEnded) {
            (res as any).status(500).json({ error: handlerErr.message });
          }
        }
      });
    }
  };
}

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    const deepgramKey = env.DEEPGRAM_API_KEY || env.VITE_DEEPGRAM_API_KEY || '';

    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
        headers: {
          'Permissions-Policy': 'unload=*'
        },
        proxy: {
          '/deepgram-ws': {
            target: 'https://api.deepgram.com/v1/listen',
            ws: true,
            changeOrigin: true,
            headers: {
              Authorization: `Token ${deepgramKey}`
            },
            rewrite: (pathStr: string) => pathStr.replace(/^\/deepgram-ws/, '')
          }
        }
      },
      plugins: [tailwindcss(), react(), localServerlessPlugin(mode)],
      optimizeDeps: {
        esbuildOptions: {
          target: 'esnext',
        },
      },
      build: {
        target: 'esnext',
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
