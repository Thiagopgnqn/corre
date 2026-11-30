import { Request, Response, NextFunction } from 'express';
import { env, allowedClientOrigins } from '../config/env.js';

export interface CsrfProtectionOptions {
  allowedOrigins?: readonly string[];
  nodeEnv?: string;
}

/**
 * Crea el middleware de protección CSRF para peticiones mutantes (POST, PUT, PATCH, DELETE).
 * 1. Exige el encabezado personalizado 'x-requested-with' o 'x-app-client'.
 * 2. Verifica que 'Origin' o 'Referer' coincida exactamente con alguno de los orígenes permitidos en CLIENT_ORIGIN.
 */
export function createCsrfProtection(options?: CsrfProtectionOptions) {
  const allowedOrigins = options?.allowedOrigins ?? allowedClientOrigins;
  const nodeEnv = options?.nodeEnv ?? env.NODE_ENV;

  return function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction): void {
    const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
    if (safeMethods.includes(req.method)) {
      return next();
    }

    // 1. Verificar header personalizado anti-CSRF
    const requestedWith = req.headers['x-requested-with'] || req.headers['x-app-client'];
    if (!requestedWith) {
      res.status(403).json({
        success: false,
        error: 'Acceso no autorizado: falta encabezado de seguridad X-Requested-With',
      });
      return;
    }

    // 2. Verificar Origin o Referer contra CLIENT_ORIGIN
    const origin = req.headers['origin'] || req.headers['referer'];
    if (origin && allowedOrigins.length > 0) {
      try {
        const originUrl = new URL(origin as string).origin;

        if (!allowedOrigins.includes(originUrl) && nodeEnv === 'production') {
          res.status(403).json({
            success: false,
            error: 'Acceso no autorizado: origen no permitido',
          });
          return;
        }
      } catch {
        res.status(403).json({
          success: false,
          error: 'Acceso no autorizado: origen inválido',
        });
        return;
      }
    }

    next();
  };
}

/**
 * Middleware de protección CSRF por defecto con la configuración del entorno.
 */
export const csrfProtection = createCsrfProtection();

