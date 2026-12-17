// Describes each table's primary key + which columns are JSON type, so the
// generic route handlers know how to (de)serialize values correctly.
export default {
  directorate_desks: { pk: 'id', json: [] },
  field_units: { pk: 'id', json: [] },
  app_credentials: { pk: 'identifier', json: [] },
  requisitions: {
    pk: 'id',
    json: [
      'target_zones',
      'target_districts',
      'target_unit_ids',
      'custom_fields',
      'google_sheet_config',
      'google_form_config',
      'forward_log',
      'additional_letters',
      'additional_resources',
      'edit_log'
    ]
  },
  submissions: { pk: 'id', json: ['data'] },
  extension_requests: { pk: 'id', json: [] },
  defaulter_notices: { pk: 'id', json: [] },
  field_unit_bunches: { pk: 'id', json: ['unit_ids'] },
   desk_repository_files: { pk: 'id', json: [] },
  apprenticeship_returns: { pk: 'id', json: ['apprentices'] },
  placement_companies: { pk: 'id', json: ['trades_required', 'target_zones', 'target_unit_ids'] },
  placement_submissions: { pk: 'id', json: [] }
};
