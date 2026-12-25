// @ts-check
// Contact CRUD (the factory), shared by the routes and the CSV import.
import { Company, Contact } from '../models/CRM.js'
import { contactList } from '../schemas/crm.js'
import { createCrudService } from './crudService.js'

export const crud = createCrudService(Contact, {
  resource: 'contact',
  list: contactList,
  searchFields: ['name', 'email'],
  populate: { path: 'companyId', select: 'name' },
  activityLabel: 'Contact',
  indexAs: 'contact',
  parentOf: 'contact',
  references: (body) => [{ field: 'companyId', model: Company, ids: body.companyId, lock: true }],
})
