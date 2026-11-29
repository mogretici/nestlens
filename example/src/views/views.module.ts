import { Global, Module } from '@nestjs/common';
import { NESTLENS_VIEW_ENGINE } from 'nestlens';
import { ViewService } from './view.service';

@Global()
@Module({
  providers: [
    ViewService,
    { provide: NESTLENS_VIEW_ENGINE, useExisting: ViewService },
  ],
  exports: [ViewService],
})
export class ViewsModule {}
