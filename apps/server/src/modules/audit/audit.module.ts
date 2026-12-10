import { Module } from '@nestjs/common'

import { OperationAuditRepository } from './operation/operation.repository'
import { OperationAuditService } from './operation/operation.service'
import { SecurityAuditRepository } from './security/security.repository'
import { SecurityAuditService } from './security/security.service'

@Module({
  providers: [
    OperationAuditRepository,
    OperationAuditService,
    SecurityAuditRepository,
    SecurityAuditService,
  ],
  exports: [OperationAuditService, SecurityAuditService],
})
export class AuditModule {}
