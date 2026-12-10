export interface SecurityAuditInput {
  actorType: 'user' | 'admin'
  actorId: string
  eventType: string
  resourceType?: string
  resourceId?: string
  result: 'success' | 'failed'
}
