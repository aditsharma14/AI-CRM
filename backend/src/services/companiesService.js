// @ts-check
// Company CRUD (the factory), shared by the routes and the CSV import.
import { Company } from '../models/CRM.js'
import { companyList } from '../schemas/crm.js'
import { createCrudService } from './crudService.js'
import { reindexCompanyDependents } from './ragIndexService.js'

export const crud = createCrudService(Company, {
  resource: 'company',
  list: companyList,
  searchFields: ['name'],
  activityLabel: 'Company',
  indexAs: 'company',
  parentOf: 'company',
  // The name is part of the text of every lead, deal and contact that mentions the company.
  onChange: reindexCompanyDependents,
})
