import { HttpService } from '@nestjs/axios';
import { Injectable, NotFoundException } from '@nestjs/common';
import { isAxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import { SelfUrl } from './self-url';
import type { StockLevel } from './warehouse.controller';

/** Asks the warehouse API for stock, over HTTP, through the recorded `HttpService`. */
@Injectable()
export class InventoryClient {
  constructor(
    private readonly http: HttpService,
    private readonly self: SelfUrl,
  ) {}

  async stockOf(productId: number): Promise<StockLevel> {
    try {
      const response = await firstValueFrom(
        this.http.get<StockLevel>(
          this.self.to(`/warehouse/stock/${productId}`),
        ),
      );
      return response.data;
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 404) {
        throw new NotFoundException(
          `The warehouse has no product ${productId}`,
        );
      }
      throw error;
    }
  }
}
