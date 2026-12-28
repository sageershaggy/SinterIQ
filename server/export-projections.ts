// Deliberate projections. Future columns do not become downloadable by default.
export const exportedTables: Readonly<Record<string, string>> = {
  lead_library_ledger: 'company_id,lead_id,project_id,job_id,added_at',
  approved_answers: 'id,project_id,brand_id,owner_id,question,answer,tags,status,revision',
  training_flags: 'project_id,rule_number,rule_hash',
  accounts:
    "id,name,username,email,role,CASE WHEN removed_at IS NOT NULL THEN 'removed' WHEN active=0 THEN 'revoked' WHEN password_set=0 THEN 'invited' ELSE 'active' END AS status,created_at",
  ai_worker_days: 'worker,day,done,failed',
  ai_usage_events:
    'id,month,feature,project_id,lead_id,provider,model,input_tokens,output_tokens,units,cost_micros,cost_source,actor,created_at,trace_id',
  api_usage_events: 'id,month,provider,action,project_id,units,actor,detail,created_at',
  assignment_rules:
    'id,project_id,name,position,enabled,conditions_json,target_type,target_account_id,target_account_ids_json,created_by,created_at,updated_at',
  daily_shares: 'project_id,enabled,daily_limit,account_ids_json,country,percentages_json,filter_json',
  daily_share_assignments: 'project_id,day,lead_id,account_id',
  audit_events: 'id,project_id,actor,action,detail,created_at,account_id',
  brands:
    'id,name,services_json,colour,sort_order,archived_at,created_by,created_at,updated_at,voice_kit_json',
  call_logs:
    'id,project_id,lead_id,outcome,notes,created_by,created_at,next_action_at,created_by_id',
  campaign_form_stats: 'campaign_id,project_id,day,created,duplicate,spam,invalid,refused,capped',
  campaign_members:
    'id,project_id,campaign_id,lead_id,member_status,status_override,added_by_id,added_by,added_at,updated_at',
  campaign_submissions:
    'id,project_id,campaign_id,campaign_revision,lead_id,outcome,company,website,contact_name,contact_email,contact_phone,ask,consent_text,consent_at,erased_at,created_at,utm_source,utm_medium,utm_campaign,utm_content,utm_term,form_kind,website_form_id',
  campaigns:
    'id,project_id,name,channel,brand_id,service,lane,headline,intro,consent_text,privacy_url,assign_to,status,daily_cap,revision,created_by_id,created_by,created_at,updated_at,campaign_type,start_date,end_date,actual_cost,cost_currency',
  company_brands:
    'project_id,lead_id,website_key,page_url,logo_sha,logo_url,logo_width,logo_height,logo_light,logo_colours_json,colours_json,theme,heading_font,body_font,removed_logos_json,checked_at',
  company_changes:
    'id,project_id,lead_id,refresh_id,kind,text,quote,source_url,category,detected_at',
  company_images:
    'id,project_id,lead_id,file_id,brand_id,template,facts_json,facts_hash,lead_revision,created_by,created_at,superseded_at,company_logo',
  company_page_snapshots:
    'id,project_id,lead_id,url,category,sentence_hashes,content_hash,fetched_at',
  opportunities:
    'id,project_id,lead_id,name,stage,expected_value,expected_currency,expected_close_date,confidence,close_date_pushes,sales_next_step,owner_id,created_at,updated_at,legacy_deal_id,plan,monthly_value,currency,setup_fee,minimum_term_months,lost_reason,reason_code,competitor_name,closed_at',
  deal_field_history:
    'id,project_id,lead_id,field,previous_value,new_value,changed_by_id,changed_by,changed_at,deal_id',
  deals:
    'id,project_id,lead_id,outcome,plan,setup_fee,monthly_value,minimum_term_months,currency,lost_reason,reason_code,competitor_name,created_by_id,created_by,created_at,updated_by,updated_at',
  discovery_templates: 'project_id,training_version,templates_json,model,created_at',
  dna_answers: 'id,run_id,question_id,question_key,answer,found,evidence_json',
  dna_questions:
    'id,project_id,key,question,guidance,built_in,position,active,created_by,created_at,updated_at',
  dna_refresh_runs:
    'id,project_id,lead_id,trigger,band,status,skip_reason,pages_read,pages_changed,input_tokens,output_tokens,reserved_tokens,material,requalify_suggested,started_at,finished_at,created_by',
  website_moves: 'project_id,lead_id,previous,website,source_url,evidence,kept',
  dna_runs:
    'id,project_id,lead_id,source_ids_json,questions_json,website_issue,provider,model,input_tokens,output_tokens,created_by,created_at',
  dna_sources:
    'id,project_id,lead_id,kind,url,title,page_kind,text,content_hash,http_status,fetched_at,captured_by_id,superseded_at,accepted_for_host',
  duplicate_decisions: 'project_id,lead_a_id,lead_b_id,decision,decided_by_id,decided_by,decided_at',
  email_bounces: 'id,recipient,project_id,lead_id,source,status_code,created_at,mailbox_id',
  email_deliveries: 'id,project_id,lead_id,recipient,status,message_id,started_at,error,mailbox_id,reply_to_message_id,resolved_at,resolved_by,resolution_note',
  email_drafts: 'project_id,lead_id,account_id,revision,document_json,updated_at,ai_unapproved,ai_approved_at',
  email_files:
    'id,project_id,kind,filename,content_type,size,sha256,width,height,account_id,created_by,created_at,generated',
  email_message_files: 'message_id,file_id,disposition',
  email_messages:
    'id,project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,internet_message_id,from_email,created_by_id,mailbox_id,sent_by_account_id,kind,template_id,template_revision,recipient_zone',
  email_snippets:
    'id,project_id,shortcut,title,body,owner_id,availability,created_by,created_at,updated_at',
  email_suppressions: 'recipient,reason,created_at,source,incoming_message_id',
  email_template_revisions:
    'id,project_id,template_id,revision,name,brand_id,purpose,service,subject,preview_text,html,blocks_json,status,availability,saved_by_id,saved_by,saved_at,ai_prompt',
  extension_capture_events: 'id,account_id,project_id,signal_id,lead_id,outcome,created_at',
  funnel_enrollments:
    'id,project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_step,next_send_at,reason,created_at,updated_at,schedule_json,stop_cause,contact_id,variant,mailbox_id,paused_at,paused_until,paused_by,pause_reason,first_message_id,as_default,approved_step,approved_at,approved_by',
  funnels:
    'id,project_id,name,audience,steps_json,status,revision,created_at,created_by,stop_on_reply,skip_weekends,fit_band,updated_at,track_opens',
  import_screen_verdicts: 'project_id,training_version,row_hash,verdict,reason,rule,created_at',
  inbound_escalations: 'project_id,lead_id,came_to_us_at,escalated_at,working_minutes,notified_count',
  incoming_messages:
    'id,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,attachment_count,notice,project_id,lead_id,read_at,linked_at,created_at,mailbox_project_id,reply_category,reply_summary,ooo_return_date,mailbox_id,handled_at,reply_category_by',
  lead_audits:
    'id,project_id,lead_id,channel,status,video_id,message_id,note,sent_by_id,sent_by,created_at,sent_at,week_start,voided_at,voided_by',
  lead_comments: 'id,project_id,lead_id,author_id,author,body,created_at,updated_at',
  lead_contacts:
    'id,project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by,profile_url,source_kind,buying_role,field_sources_json',
  company_checks: 'id,project_id,lead_id,result,name,website_key,country,dna_run_id,method,checked_by,checked_at,voided_at,void_reason',
  address_confirmations: 'project_id,lead_id,email,confirmed_at,confirmed_by,note',
  lead_website_emails: 'id,project_id,lead_id,email,source_url,found_at',
  lead_feedback:
    'id,project_id,lead_id,run_id,verdict,expected_decision,notes,applied_version,created_by,created_at',
  lead_field_history:
    'id,project_id,lead_id,field,previous_value,new_value,origin,evidence,source_url,changed_at,changed_by',
  lead_intake:
    'id,project_id,lead_id,how,campaign_id,submission_id,detail,utm_source,utm_medium,utm_campaign,utm_content,utm_term,created_by_id,created_at',
  lead_quick_decisions:
    'id,project_id,lead_id,lead_revision,training_version,verdict,score,result_json,created_at,created_by',
  lead_research_citations:
    'id,project_id,lead_id,field,value,evidence,source_url,source_kind,created_at,created_by',
  lead_research_runs:
    'id,project_id,lead_id,origin,lead_revision,result_revision,summary_json,created_at,created_by',
  lead_status_events:
    'id,project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason',
  video_sender: 'project_id,facts_json,reply,person,title,website,email,also,say,meeting_uae,meeting_other',
  flow_kits: 'project_id,lead_id,revision,state,script_json',
  intro_videos:
    'id,project_id,lead_id,brand_id,service,state,error,angle,script_json,facts_json,script_source,rules_id,rules_version,script_approved_by,script_approved_at,board_json,problems_json,seconds,bytes,share_on,revision,created_by,created_at,updated_at',
  lead_videos:
    'id,project_id,lead_id,brand_id,script_json,script_facts_hash,script_source,rules_id,rules_version,video_url,video_host,status,created_by,created_at,updated_at,sent_message_id,sent_at,superseded_at',
  video_rules: 'id,project_id,version,title,body,source,created_by,created_at',
  leads:
    'id,project_id,name,name_key,website,website_key,country,country_checked_at,country_checked_by,market_score_exception,industry,notes,revision,status,score,confidence,latest_run_id,training_version,qualified_revision,reviewed,outreach_hold,legacy_id,created_at,updated_at,contact_name,contact_role,city,employee_count,contact_email,contact_phone,company_email,company_phone,company_linkedin,address,contact_status,assigned_to,assigned_at,outreach_status,archived_at,archived_reason,archived_by,service_fit,brand_id,brand_fixed_at,list_data,created_by,created_via,campaign_id,lane,channel,intake_channel,intake_detail,came_to_us_at,contacts_erased_at,sales_next_step,sales_next_step_at,utm_source,utm_medium,utm_campaign,utm_content,utm_term',
  mailboxes:
    'id,project_id,brand_id,owner_id,active,from_name,from_email,reply_to,copy_to,signature,imap_enabled,imap_enabled_by,imap_last_sync,imap_last_error,daily_cap,warmup_started_on,dkim_selector,spf_status,dkim_status,dmarc_status,dmarc_policy,dns_checked_at,paused_at,pause_reason,pause_detail,health_reset_at,revision,created_at,created_by',
  notifications: 'id,account_id,project_id,lead_id,kind,title,created_at,read_at',
  outreach_events: 'id,project_id,lead_id,outcome,notes,created_by,created_at',
  project_email_templates:
    'id,project_id,name,category,description,subject,preview_text,blocks_json,created_by,created_at,html,brand_id,purpose,service,owner_id,status,revision,availability,updated_at,approved_by,approved_at,retired_by,retired_at,ai_prompt',
  project_members: 'project_id,account_id,assigned_by,assigned_at',
  project_notifications: 'id,account_id,project_id,kind,title,created_at,read_at',
  project_revenue_targets: 'project_id,month,currency,monthly_target,updated_by,updated_at',
  projects:
    'id,name,description,website,revision,trained_revision,active_version,rubric_json,created_at,updated_at,weak_site_opportunity,first_email_max_words,subject_max_length,first_email_allow_links,first_email_plain_text,market_countries,track_email_opens,track_email_clicks,archived_at,archived_by',
  qualification_job_items: 'id,job_id,project_id,lead_id,status,decision,error,updated_at,attempts',
  qualification_jobs:
    'id,project_id,status,scope,task,training_version,training_revision,total,done,failed,skipped,failure_streak,current_lead_id,stop_requested_by,last_error,provider_reset_at,codex_since,created_by_id,created_by,created_at,updated_at,finished_at',
  qualification_runs:
    "id,project_id,lead_id,training_version,lead_revision,CASE WHEN json_valid(result_json) THEN json_extract(result_json,'$.decision') END AS decision,CASE WHEN json_valid(result_json) THEN json_extract(result_json,'$.score') END AS score,CASE WHEN json_valid(result_json) THEN json_extract(result_json,'$.summary') END AS summary,result_json,evidence_json,provider,model,created_at,created_by,input_tokens,output_tokens",
  research_log_passes:
    'id,project_id,lead_id,website,discovered,tried_json,applied_json,notes_json,refused_count,created_at,created_by,searches_json,pages_json',
  reviews: 'id,run_id,decision,notes,created_by,created_at',
  rule_suggestions:
    'id,project_id,kind,basis,feature_key,rule_text,with_positive,total_positive,with_negative,total_negative,lead_ids_json,status,project_revision,computed_at,decided_by,decided_at,approved_revision,dismissed_total',
  sales_calls:
    'id,project_id,lead_id,scheduled_at,channel,caller_id,status,result,call_log_id,created_by_id,created_by,created_at,closed_at,replaces_call_id',
  sales_handoffs:
    'id,project_id,lead_id,note,source,incoming_message_id,call_log_id,requested_owner_id,owner_id,given_by_id,given_by,given_at,taken_at,later_on,updated_at,expected_value,expected_currency,expected_close_date,confidence,close_date_pushes',
  scheduled_emails:
    'id,project_id,lead_id,account_id,created_by,to_email,subject,preview_text,html,body,attachment_ids_json,funnel_id,followups_json,template_id,template_revision,reply_to_message_id,lead_revision,brand_id,scheduled_for,original_scheduled_for,recipient_tz_label,recipient_zone,revision,status,blocked_reason,sent_message_id,ai_origin,ai_approved_at,ai_approved_by_id,created_at,updated_at',
  sequence_step_tasks: 'id,project_id,lead_id,enrollment_id,funnel_id,step,task_id,created_at',
  sequence_tasks:
    'id,project_id,lead_id,enrollment_id,funnel_id,step,kind,title,note,assignee_id,due_at,status,call_log_id,created_at,done_at',
  settings: 'key,value',
  signal_pull_windows: 'project_id,source,last_run_at',
  signal_queries:
    'id,project_id,source,query,enabled,interval_minutes,filters_json,last_run_at,last_error',
  signals:
    'id,project_id,source,url,title,posted_at,captured_at,text,company_name,company_website,matched_category,quote,status,lead_id,created_by,metadata_json,workflow_status,assigned_to,proposal_draft,company_edited',
  signup_domains: 'domain,added_by,added_at',
  source_uploads:
    'id,project_id,source_id,filename,size,status,characters,words,reason,created_at,created_by,file_sha256,duplicate_of',
  sources: 'id,project_id,kind,title,url,content,filename,mime,sha256,created_at,file_sha256',
  saved_views: 'id,project_id,page,name,filters_json,columns_json,sort,owner_id,shared,created_at,updated_at',
  saved_view_pins: 'project_id,view_id,account_id',
  monday_preferences: 'account_id,enabled',
  monday_deliveries: 'account_id,week,status,attempted_at',
  tasks:
    'id,project_id,lead_id,owner_id,title,due_at,done_at,created_by_id,created_by,created_at,updated_at',
  training_analyses: 'id,project_id,revision,result_json,model,created_at,created_by',
  training_version_rules: 'project_id,version,suggestion_id,kind,rule_text',
  training_versions: 'id,project_id,version,revision,snapshot_json,created_at,created_by',
  website_forms:
    'id,project_id,campaign_id,name,allowed_origins_json,daily_cap,active,created_by_id,created_by,created_at,updated_at',
  whatsapp_chats: 'id,project_id,lead_id,consent_id,phone,message,opened_by_id,opened_by,opened_at',
  whatsapp_consents:
    'id,project_id,lead_id,contact_id,phone,kind,source,wording,evidence_message_id,evidence_call_id,occurred_at,recorded_by_id,recorded_by,recorded_at',
  whatsapp_suppressions: 'phone,reason,created_at',
  workspace_profile:
    'id,company_name,product_name,support_email,footer_address,footer_note,logo_type,stage_labels_json,onboarded_at,updated_by,updated_at,onboarding_json',
};

export const omittedTables: Readonly<Record<string, string>> = {
  audit_control: 'Internal data audit lease and progress',
  audit_queue: 'Data audit work in progress',
  audit_changes: 'Pending audit repair notifications',
  audit_journal: 'Private data audit rollback records',
  audit_readings: 'Private data audit reader verdicts',
  flow_usage_events: 'Manager-only Flow kit upload accounting',
  workspace_apollo_contacts: 'Unscoped Apollo index. Matched contacts are exported with their company in lead_contacts.csv.',
  address_confirmation_history: 'Retired personal address evidence',
  confirmed_address_queue: 'Companies awaiting an address check',
  confirmed_address_leads: 'Derived index of companies with usable address proof',
  contact_find_tasks: 'Private website contact candidates and internal search progress',
  contact_find_sites: 'Internal domain cooldown and hourly crawl accounting',
  bulk_imports: 'Private Manager schedules and worker settings',
  bulk_import_runs: 'Private import history and pending company IDs',
  lead_library_config: 'Encrypted Google Drive service account credentials',
  lead_library_files: 'Lead Library catalog rebuilt from Drive',
  lead_library_jobs: 'Temporary import filters, progress and file positions',
  lead_library_candidates: 'Uncommitted library rows with contact details',
  lead_library_usage: 'Internal daily import allowance accounting',
  lead_library_cursors: 'Private Drive file IDs and resume positions',
  calendar_config: 'Encrypted calendar app credentials',
  calendar_connections: 'Private calendar tokens',
  calendar_states: 'Session-bound OAuth state and PKCE verifiers',
  calendar_outbox: 'Internal calendar event IDs and retry state',
  slack_config: 'Encrypted Slack app credentials',
  slack_preferences: 'Private Slack delivery choices',
  extension_status_tokens: 'Session-bound extension token hashes and rate counters',
  alert_deliveries: 'Internal alert delivery deduplication and retry state',
  sending_checks: 'Workspace sending counts and notification history',
  alert_reminders_sent: 'Legacy internal alert reminder deduplication state',
  auth_events: 'Authentication history and hashed client addresses',
  install_usage: 'Install billing counters',
  account_tokens: 'Single-use account credentials',
  assistant_members: 'Internal assistant access permissions',
  assistant_blocked: 'Internal assistant tool permissions',
  assistant_tool_settings: 'Internal assistant tool controls',
  assistant_tool_usage: 'Internal assistant tool usage counters',
  assistant_tool_events: 'Private assistant tool audit',
  assistant_threads: 'Private assistant conversations',
  assistant_thread_state: 'Private assistant follow-ups',
  assistant_messages: 'Private assistant conversations',
  assistant_turns: 'Private assistant conversations',
  assistant_actions: 'Private assistant conversations',
  qualification_charges: 'Workspace qualification spend ledger',
  qualification_reservations: 'Outstanding qualification call estimates',
  qualification_codes: 'Single-use bulk qualification codes',
  qualification_code_requests: 'Account verification email delivery limits',
  qualification_starts: 'Rolling hourly BDA qualification limits',
  assistant_budget: 'Internal assistant usage counters',
  assistant_feedback: 'Private assistant answer feedback',
  assistant_turn_metrics: 'Internal assistant latency and failure counters',
  assistant_eval_runs: 'Internal assistant evaluation runs',
  nba_queue: 'Internal next-best-action ranking queue',
  nba_versions: 'Internal next-best-action change counters',
  nba_rankings: 'Internal per-person next-best-action rankings',
  nba_dismissed: 'Private per-person Not now choices',
  nba_usage: 'Internal next-best-action daily ranking counters',
  nba_settings: 'Internal next-best-action ranking limits',
  nba_views: 'Private record view times used to choose who is ranked',
  nba_service: 'Worker bookkeeping: when each project was last served',
  funnel_message_opens: 'Tracking tokens and open counters',
  email_links: 'Tracking tokens and their link addresses',
  email_link_clicks: 'Click times recorded against tracking tokens',
  email_test_sends: 'Private test destinations and Manager delivery log',
  email_ai_origins: 'Internal AI output fingerprints',
  first_email_jobs: 'Internal queue for first email drafts',
  ai_service_attempts: 'Diagnostic AI service metadata',
  request_history: 'Diagnostic request metadata',
  request_operations: 'Diagnostic operation metadata',
  workspace_operations: 'Background task diagnostics',
  inspection_epochs: 'Diagnostic encryption epochs',
  inspection_payloads: 'Encrypted, short-lived diagnostic payloads',
  mailbox_cursors: 'Legacy synchronization state',
  mailbox_imap_cursors: 'Mailbox synchronization state',
  meta: 'Internal flags and schema migrations',
  preserved_research: 'Legacy records in an untyped format',
  project_ai_settings: 'Encrypted per-project AI and search provider keys and funding settings',
  project_alert_webhooks: 'Webhook access credentials',
  project_mailbox_cursors: 'Mailbox synchronization state',
  project_mailboxes: 'Legacy mailbox credentials',
  sessions: 'Authentication and impersonation state',
  sqlite_stat1: 'SQLite query planner statistics',
  sqlite_stat4: 'SQLite query planner statistics',
  sqlite_sequence: 'SQLite counters',
  submissions: 'Internal request IDs and replay fingerprints',
  system_email: 'Account delivery credentials',
  unsubscribe_tokens: 'Single-use recipient tokens',
  workspace_exports: 'Internal archive and download tracking',
};
