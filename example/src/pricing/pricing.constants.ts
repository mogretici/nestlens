/** The `ClientProxy` the HTTP side asks the pricing microservice through. */
export const PRICING_CLIENT = Symbol('PRICING_CLIENT');

/**
 * Where the example's TCP microservice listens, beside the HTTP application.
 *
 * Read when it is needed rather than at import, so a test can name a free port
 * before it boots the application.
 */
export const microservicePort = (): number =>
  Number(process.env.MICROSERVICE_PORT ?? 3011);

export interface QuoteRequest {
  productId: number;
  quantity: number;
}

export interface Quote {
  productId: number;
  unitPrice: number;
  quantity: number;
  total: number;
}

/** What `RpcException` carries back to the caller when there is no product. */
export interface PricingError {
  code: 'PRODUCT_NOT_FOUND';
  message: string;
}

export const isPricingError = (value: unknown): value is PricingError =>
  typeof value === 'object' &&
  value !== null &&
  (value as { code?: unknown }).code === 'PRODUCT_NOT_FOUND';
