---
sidebar_position: 1
---

# Access Control

NestLens provides comprehensive access control mechanisms to secure your dashboard and protect sensitive application data.

## Overview

Access control in NestLens operates on multiple layers:

1. **Environment Restrictions** - Limit access to specific environments
2. **IP Whitelisting** - Restrict access by IP address
3. **Custom Authorization** - Implement custom authentication logic
4. **Role-Based Access** - Control access based on user roles

### Guard Evaluation Order

`NestLensGuard` evaluates these checks in a fixed order. The first failing check denies access:

1. **Rate limit** - per-IP request limit (checked before anything else; returns `429 Too Many Requests` when exceeded)
2. **Host name over loopback** - a connection that arrived on a loopback address must name a loopback host or one in `allowedHosts` (`403`); see [DNS Rebinding](#dns-rebinding)
3. **Environment** - current environment must be in `allowedEnvironments`
4. **IP whitelist** - client IP must match `allowedIps` (only enforced when `allowedIps` is non-empty)
5. **`canAccess`** - the custom function must not return `false`
6. **`requiredRoles`** - the user must have all required roles

A route that changes something then also passes `SameOriginGuard`; see
[Cross-Site Requests](#cross-site-requests).

> **Important:** `requiredRoles` is **only** enforced when `canAccess` returns an `AuthUser` **object**. If `canAccess` returns a boolean `true` (or is not defined), the attached user is `undefined` and the role check is skipped entirely. To use role-based access, your `canAccess` function must return an `AuthUser` object, not just `true`.

## Cross-Site Requests

`NestLensGuard` decides *who* may use the API, and it often lets a browser in
on its own: an IP whitelist that includes the developer's machine, a
`canAccess` that reads a session cookie. That browser can then be made to send
requests by any page it opens. A `<form method="post">` on another site needs
no script and no preflight, and with `app.enableCors()` a cross-site `fetch`
reaches `DELETE` and `PATCH` routes as well.

So every route that changes something — pausing and resuming recording,
running pruning, deleting entries, resolving them, adding and removing tags
and monitored tags, replaying a request — also passes `SameOriginGuard`, and
refuses:

- a request a browser marks `Sec-Fetch-Site: cross-site` or `same-site`
  (`403`); `same-origin` and `none` pass;
- from a browser without `Sec-Fetch-Site`, an `Origin` that is not the host
  the request came to, and the opaque `Origin: null` (`403`);
- a body that is not `application/json`, and a type other than JSON on a
  request without one — the form encodings and `text/plain` a page can send
  without asking (`415`).

A caller that sends neither `Sec-Fetch-Site` nor `Origin` is not a browser —
`curl`, a script, `nestlens-mcp` — and is answered as `NestLensGuard` decides.
`GET` routes change nothing and are not checked. No token is needed: the
dashboard calls its API from its own origin.

## DNS Rebinding

A page on another site can reach a NestLens on your own machine without any
cross-site request. Its name, say `rebind.attacker.example`, first resolves to
the attacker's server, which serves the page, and then to `127.0.0.1`. The
page's requests to its own origin now reach your application at
`localhost:3000`. The browser sees them as same-origin, so they pass
`SameOriginGuard`. They come from `127.0.0.1`, so they pass
`allowedIps: ['127.0.0.1']`. They could read every entry, replay requests and
delete what was recorded.

What the page cannot change is the `Host` header, which still names the
attacker. So when a connection arrives on a loopback address, NestLens answers
only these `Host` names, with any port:

- `localhost` and any `*.localhost` name;
- `127.0.0.1` and every other `127.x.x.x` address;
- `[::1]`;
- the names you list in `authorization.allowedHosts`.

Any other name gets `403`, on every NestLens route, reads included: the API,
the live stream and the dashboard page. This holds with NestLens mounted on
your application and on a [listener of its own](./network-isolation.md), on
Express and on Fastify.

A connection that arrived on any other address, such as a server reached by
its real hostname, is not checked. A request without a `Host` header is not
from a browser and is not checked either.

List a name when the application is served under it over loopback. That
covers a name that `/etc/hosts` maps to `127.0.0.1`, and a reverse proxy on
the same machine that forwards the public `Host` to `127.0.0.1`:

```typescript
NestLensModule.forRoot({
  authorization: {
    allowedHosts: ['dev.myapp.test', 'monitoring.example.com'],
  },
});
```

Names are matched case-insensitively, without the port. Each is an exact name,
with no wildcards. A name you list is trusted to point at your own machine.

## Environment Restrictions

The simplest form of access control limits NestLens to specific environments.

### Default Behavior

By default, NestLens only runs in development environments:

```typescript
// Default configuration
{
  authorization: {
    allowedEnvironments: ['development', 'local', 'test']
  }
}
```

### Custom Environments

Configure which environments can access NestLens:

```typescript
NestLensModule.forRoot({
  authorization: {
    allowedEnvironments: ['development', 'staging'],
    environmentVariable: 'NODE_ENV', // default
  },
})
```

### Allow All Environments

Set to `null` to allow any environment:

```typescript
NestLensModule.forRoot({
  authorization: {
    allowedEnvironments: null, // Allow all environments
  },
})
```

**Warning**: Only use in production if you have other security measures in place.

### Disable All Environments

Set to empty array to completely disable:

```typescript
NestLensModule.forRoot({
  authorization: {
    allowedEnvironments: [], // Disable completely
  },
})
```

### Custom Environment Variable

Use a different environment variable:

```typescript
NestLensModule.forRoot({
  authorization: {
    environmentVariable: 'APP_ENV',
    allowedEnvironments: ['dev', 'qa'],
  },
})
```

## Custom Authorization

Implement custom authentication and authorization logic.

### Basic Authorization Function

```typescript
import { Request } from 'express';

NestLensModule.forRoot({
  authorization: {
    canAccess: (req: Request) => {
      // Check for API key
      const apiKey = req.headers['x-api-key'];
      return apiKey === process.env.NESTLENS_API_KEY;
    },
  },
})
```

### Async Authorization

Use async functions for database or external checks:

```typescript
NestLensModule.forRoot({
  authorization: {
    canAccess: async (req: Request) => {
      const token = req.headers.authorization?.replace('Bearer ', '');

      if (!token) {
        return false;
      }

      // Verify with external service
      const isValid = await authService.verifyToken(token);
      return isValid;
    },
  },
})
```

### Session-Based Authorization

Check user session:

```typescript
NestLensModule.forRoot({
  authorization: {
    canAccess: (req: Request) => {
      // Require authenticated session
      return req.session?.user?.isAuthenticated === true;
    },
  },
})
```

### JWT-Based Authorization

Verify JWT tokens:

```typescript
import { JwtService } from '@nestjs/jwt';

NestLensModule.forRoot({
  authorization: {
    canAccess: async (req: Request) => {
      const token = req.headers.authorization?.replace('Bearer ', '');

      if (!token) {
        return false;
      }

      try {
        const jwtService = new JwtService({
          secret: process.env.JWT_SECRET,
        });
        await jwtService.verifyAsync(token);
        return true;
      } catch {
        return false;
      }
    },
  },
})
```

## Role-Based Access Control

Restrict access based on user roles.

### Return User Object

Return an `AuthUser` object from `canAccess` to enable role checking:

```typescript
import { AuthUser } from 'nestlens';

NestLensModule.forRoot({
  authorization: {
    canAccess: async (req: Request): Promise<AuthUser | boolean> => {
      const token = req.headers.authorization?.replace('Bearer ', '');

      if (!token) {
        return false;
      }

      const user = await authService.verifyToken(token);

      if (!user) {
        return false;
      }

      // Return user object with roles
      return {
        id: user.id,
        name: user.name,
        email: user.email,
        roles: user.roles, // e.g., ['admin', 'developer']
      };
    },
    requiredRoles: ['admin'], // User must have ALL specified roles
  },
})
```

### AuthUser Interface

The `AuthUser` object structure:

```typescript
interface AuthUser {
  id: string | number;
  name?: string;
  email?: string;
  roles?: string[];
  [key: string]: unknown; // Additional custom fields
}
```

### Required Roles

Specify which roles can access NestLens:

```typescript
NestLensModule.forRoot({
  authorization: {
    canAccess: (req) => {
      // Return user with roles
      return {
        id: req.user.id,
        roles: req.user.roles,
      };
    },
    requiredRoles: ['admin'], // Only admins
  },
})
```

### Multiple Roles (AND Logic)

Users must have ALL of the specified roles:

```typescript
NestLensModule.forRoot({
  authorization: {
    requiredRoles: ['admin', 'developer'], // User must have BOTH roles
  },
})
```

If you need OR logic (user needs at least one role), implement it in your `canAccess` function:

```typescript
NestLensModule.forRoot({
  authorization: {
    canAccess: async (req) => {
      const user = await getUser(req);
      if (!user) return false;

      // OR logic: user needs at least one of these roles
      const allowedRoles = ['admin', 'developer', 'qa'];
      const hasAnyRole = user.roles.some(role => allowedRoles.includes(role));

      if (!hasAnyRole) return false;

      return { id: user.id, roles: user.roles };
    },
    // Don't use requiredRoles here - we handled it in canAccess
  },
})
```

### Accessing User Context

The authenticated user is available in the request:

```typescript
// In custom API endpoints or middleware
const nestlensUser = (req as any).nestlensUser;
console.log('User accessing NestLens:', nestlensUser);
```

## Combining Security Layers

Use multiple security layers together:

```typescript
NestLensModule.forRoot({
  authorization: {
    // Layer 1: Environment
    allowedEnvironments: ['development', 'staging', 'production'],

    // Layer 2: IP Whitelist
    allowedIps: ['192.168.1.*', '10.0.0.*'],

    // Layer 3: Custom Auth
    canAccess: async (req: Request) => {
      // Check authentication
      const user = await authService.getCurrentUser(req);

      if (!user) {
        return false;
      }

      // Return user for role checking
      return {
        id: user.id,
        name: user.name,
        roles: user.roles,
      };
    },

    // Layer 4: Required Roles
    requiredRoles: ['admin'],
  },
})
```

All layers must pass for access to be granted.

## Production Considerations

### Recommended Production Setup

```typescript
NestLensModule.forRoot({
  // Only enable if needed in production
  enabled: process.env.NESTLENS_ENABLED === 'true',

  authorization: {
    // Strict environment control
    allowedEnvironments: process.env.NESTLENS_ENVIRONMENTS?.split(','),

    // IP whitelist for office/VPN
    allowedIps: process.env.NESTLENS_ALLOWED_IPS?.split(','),

    // Require authentication
    canAccess: async (req) => {
      const user = await authService.authenticate(req);
      return user ? {
        id: user.id,
        roles: user.roles,
      } : false;
    },

    // Admin only
    requiredRoles: ['admin', 'super-admin'],
  },
})
```

### Environment Variables

```bash
# .env.production
NESTLENS_ENABLED=false
NESTLENS_ENVIRONMENTS=production
NESTLENS_ALLOWED_IPS=192.168.1.0/24,10.0.0.0/8
```

### Disable in Production

Safest approach for production:

```typescript
NestLensModule.forRoot({
  enabled: process.env.NODE_ENV !== 'production',
})
```

## Rate Limiting

Prevent abuse with built-in rate limiting:

```typescript
NestLensModule.forRoot({
  rateLimit: {
    windowMs: 60 * 1000, // 1 minute
    maxRequests: 100,     // 100 requests per minute per IP
  },
})
```

### Disable Rate Limiting

```typescript
NestLensModule.forRoot({
  rateLimit: false,
})
```

### Custom Rate Limits

```typescript
NestLensModule.forRoot({
  rateLimit: {
    windowMs: 15 * 60 * 1000, // 15 minutes
    maxRequests: 1000,         // 1000 requests per 15 minutes
  },
})
```

## Security Best Practices

### 1. Never Expose in Production Without Auth

```typescript
// BAD - No authentication
NestLensModule.forRoot({
  enabled: true,
  authorization: {
    allowedEnvironments: null, // Allows all
  },
})

// GOOD - Strict authentication
NestLensModule.forRoot({
  enabled: process.env.NODE_ENV !== 'production',
  authorization: {
    canAccess: async (req) => {
      return await authService.isAdmin(req);
    },
  },
})
```

### 2. Use Environment Variables

Store sensitive config in environment variables:

```typescript
NestLensModule.forRoot({
  authorization: {
    canAccess: (req) => {
      const apiKey = req.headers['x-api-key'];
      return apiKey === process.env.NESTLENS_API_KEY;
    },
  },
})
```

### 3. Combine Multiple Layers

Don't rely on a single security measure:

```typescript
NestLensModule.forRoot({
  authorization: {
    allowedEnvironments: ['staging', 'production'],
    allowedIps: process.env.OFFICE_IPS?.split(','),
    canAccess: async (req) => {
      return await authService.isAuthorized(req);
    },
    requiredRoles: ['admin'],
  },
})
```

### 4. Audit Access

Log access attempts:

```typescript
NestLensModule.forRoot({
  authorization: {
    canAccess: async (req) => {
      const user = await authService.authenticate(req);

      // Log access attempt
      await auditLog.log({
        action: 'nestlens_access',
        user: user?.id,
        ip: req.ip,
        allowed: !!user,
      });

      return user ? { id: user.id, roles: user.roles } : false;
    },
  },
})
```

### 5. Use HTTPS

Always use HTTPS in production:

```typescript
// In your main.ts
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      next();
    } else {
      res.redirect(`https://${req.headers.host}${req.url}`);
    }
  });
}
```

## Troubleshooting

### Access Denied Issues

**Issue**: Can't access dashboard despite correct credentials

**Debug Steps**:

1. **Check Environment**:
   ```typescript
   console.log('Current ENV:', process.env.NODE_ENV);
   console.log('Allowed ENVs:', config.authorization.allowedEnvironments);
   ```

2. **Check the host name**: over a loopback connection, a `403` with
   `Access denied under this host name` means the `Host` header is not a
   loopback name. Add it to `allowedHosts` (see [DNS Rebinding](#dns-rebinding)).

3. **Check IP**:
   ```typescript
   console.log('Client IP:', req.ip);
   console.log('Allowed IPs:', config.authorization.allowedIps);
   ```

4. **Test canAccess**:
   ```typescript
   const result = await config.authorization.canAccess(req);
   console.log('canAccess result:', result);
   ```

5. **Check Roles**:
   ```typescript
   console.log('User roles:', user.roles);
   console.log('Required roles:', config.authorization.requiredRoles);
   ```

### Rate Limit Errors

**Issue**: Getting 429 Too Many Requests

**Solutions**:

1. **Increase Limits**:
   ```typescript
   rateLimit: {
     maxRequests: 500, // Increase limit
   }
   ```

2. **Disable Rate Limiting**:
   ```typescript
   rateLimit: false,
   ```

3. **Check IP Binding**:
   - Multiple users behind same IP will share limit
   - Consider per-user rate limiting if needed

## Next Steps

- Configure [IP Whitelisting](./ip-whitelisting.md)
- Learn about [Data Masking](./data-masking.md)
- Review [Production Usage Best Practices](./production-usage.md)
