// Database types for the CRM schema (supabase/migrations).
// Hand-derived to match `supabase gen types typescript` output; once the
// project is linked you can regenerate with:
//   npx supabase gen types typescript --project-id <ref> --schema public > src/lib/database.types.ts

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          full_name: string;
          email: string | null;
          role: string;
          is_active: boolean;
          created_at: string;
          time_zone: string;
          google_calendar_id: string | null;
          twilio_number: string | null;
          on_clock: boolean;
          clocked_in_at: string | null;
          on_clock_seen_at: string | null;
        };
        Insert: {
          id: string;
          full_name: string;
          email?: string | null;
          role?: string;
          is_active?: boolean;
          created_at?: string;
          time_zone?: string;
          google_calendar_id?: string | null;
          twilio_number?: string | null;
          on_clock?: boolean;
          clocked_in_at?: string | null;
          on_clock_seen_at?: string | null;
        };
        Update: {
          id?: string;
          full_name?: string;
          email?: string | null;
          role?: string;
          is_active?: boolean;
          created_at?: string;
          time_zone?: string;
          google_calendar_id?: string | null;
          twilio_number?: string | null;
          on_clock?: boolean;
          clocked_in_at?: string | null;
          on_clock_seen_at?: string | null;
        };
        Relationships: [];
      };
      lookup_values: {
        Row: {
          id: string;
          category: string;
          label: string;
          sort_order: number;
          is_default: boolean;
          is_archived: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          category: string;
          label: string;
          sort_order?: number;
          is_default?: boolean;
          is_archived?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          category?: string;
          label?: string;
          sort_order?: number;
          is_default?: boolean;
          is_archived?: boolean;
          created_at?: string;
        };
        Relationships: [];
      };
      companies: {
        Row: {
          id: string;
          name: string;
          website: string | null;
          domain: string | null;
          industry_id: string | null;
          employee_band: string | null;
          revenue_band: string | null;
          phone: string | null;
          address: string | null;
          city: string | null;
          state: string | null;
          zip: string | null;
          linkedin_url: string | null;
          lead_source_id: string | null;
          notes: string | null;
          custom_fields: Json;
          external_ref: string | null;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          name: string;
          website?: string | null;
          industry_id?: string | null;
          employee_band?: string | null;
          revenue_band?: string | null;
          phone?: string | null;
          address?: string | null;
          city?: string | null;
          state?: string | null;
          zip?: string | null;
          linkedin_url?: string | null;
          lead_source_id?: string | null;
          notes?: string | null;
          custom_fields?: Json;
          external_ref?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Update: {
          id?: string;
          name?: string;
          website?: string | null;
          industry_id?: string | null;
          employee_band?: string | null;
          revenue_band?: string | null;
          phone?: string | null;
          address?: string | null;
          city?: string | null;
          state?: string | null;
          zip?: string | null;
          linkedin_url?: string | null;
          lead_source_id?: string | null;
          notes?: string | null;
          custom_fields?: Json;
          external_ref?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "companies_industry_id_fkey";
            columns: ["industry_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "companies_lead_source_id_fkey";
            columns: ["lead_source_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
        ];
      };
      contacts: {
        Row: {
          id: string;
          full_name: string;
          primary_phone: string | null;
          secondary_phone: string | null;
          email: string | null;
          mailing_address: string | null;
          lead_source_id: string | null;
          notes: string | null;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
          custom_fields: Json;
          external_ref: string | null;
          company_id: string | null;
          job_title: string | null;
          contact_role: string | null;
          linkedin_url: string | null;
        };
        Insert: {
          id?: string;
          full_name: string;
          primary_phone?: string | null;
          secondary_phone?: string | null;
          email?: string | null;
          mailing_address?: string | null;
          lead_source_id?: string | null;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
          custom_fields?: Json;
          external_ref?: string | null;
          company_id?: string | null;
          job_title?: string | null;
          contact_role?: string | null;
          linkedin_url?: string | null;
        };
        Update: {
          id?: string;
          full_name?: string;
          primary_phone?: string | null;
          secondary_phone?: string | null;
          email?: string | null;
          mailing_address?: string | null;
          lead_source_id?: string | null;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
          custom_fields?: Json;
          external_ref?: string | null;
          company_id?: string | null;
          job_title?: string | null;
          contact_role?: string | null;
          linkedin_url?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contacts_company_id_fkey";
            columns: ["company_id"];
            isOneToOne: false;
            referencedRelation: "companies";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contacts_lead_source_id_fkey";
            columns: ["lead_source_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
        ];
      };
      deals: {
        Row: {
          id: string;
          primary_contact_id: string | null;
          pipeline_stage_id: string | null;
          service_id: string | null;
          lead_temperature_id: string | null;
          last_contact_date: string | null;
          signed_contract_date: string | null;
          expected_close_date: string | null;
          actual_close_date: string | null;
          status_notes: string | null;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
          custom_fields: Json;
          pipeline_id: string | null;
          stage_id: string | null;
          is_parked: boolean;
          parked_until: string | null;
          parked_reason: string | null;
          campaign: string | null;
          date_mailed: string | null;
          external_ref: string | null;
          last_activity_at: string | null;
          last_activity_channel: string | null;
          company_id: string | null;
          needs: string | null;
          budget: number | null;
          timeline: string | null;
          one_time_amount: number | null;
          monthly_amount: number | null;
          term_months: number | null;
          lost_reason: string | null;
          total_value: number | null;
        };
        Insert: {
          id?: string;
          primary_contact_id?: string | null;
          pipeline_stage_id?: string | null;
          service_id?: string | null;
          lead_temperature_id?: string | null;
          last_contact_date?: string | null;
          signed_contract_date?: string | null;
          expected_close_date?: string | null;
          actual_close_date?: string | null;
          status_notes?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
          custom_fields?: Json;
          pipeline_id?: string | null;
          stage_id?: string | null;
          is_parked?: boolean;
          parked_until?: string | null;
          parked_reason?: string | null;
          campaign?: string | null;
          date_mailed?: string | null;
          external_ref?: string | null;
          last_activity_at?: string | null;
          last_activity_channel?: string | null;
          company_id?: string | null;
          needs?: string | null;
          budget?: number | null;
          timeline?: string | null;
          one_time_amount?: number | null;
          monthly_amount?: number | null;
          term_months?: number | null;
          lost_reason?: string | null;
        };
        Update: {
          id?: string;
          primary_contact_id?: string | null;
          pipeline_stage_id?: string | null;
          service_id?: string | null;
          lead_temperature_id?: string | null;
          last_contact_date?: string | null;
          signed_contract_date?: string | null;
          expected_close_date?: string | null;
          actual_close_date?: string | null;
          status_notes?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
          custom_fields?: Json;
          pipeline_id?: string | null;
          stage_id?: string | null;
          is_parked?: boolean;
          parked_until?: string | null;
          parked_reason?: string | null;
          campaign?: string | null;
          date_mailed?: string | null;
          external_ref?: string | null;
          last_activity_at?: string | null;
          last_activity_channel?: string | null;
          company_id?: string | null;
          needs?: string | null;
          budget?: number | null;
          timeline?: string | null;
          one_time_amount?: number | null;
          monthly_amount?: number | null;
          term_months?: number | null;
          lost_reason?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "deals_company_id_fkey";
            columns: ["company_id"];
            isOneToOne: false;
            referencedRelation: "companies";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deals_lead_temperature_id_fkey";
            columns: ["lead_temperature_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deals_pipeline_id_fkey";
            columns: ["pipeline_id"];
            isOneToOne: false;
            referencedRelation: "pipelines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deals_pipeline_stage_id_fkey";
            columns: ["pipeline_stage_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deals_primary_contact_id_fkey";
            columns: ["primary_contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deals_service_id_fkey";
            columns: ["service_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deals_stage_id_fkey";
            columns: ["stage_id"];
            isOneToOne: false;
            referencedRelation: "pipeline_stages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deals_stage_in_pipeline_fk";
            columns: ["pipeline_id", "stage_id"];
            isOneToOne: false;
            referencedRelation: "pipeline_stages";
            referencedColumns: ["pipeline_id", "id"];
          },
        ];
      };
      deal_contacts: {
        Row: {
          deal_id: string;
          contact_id: string;
          role: string | null;
          created_at: string;
        };
        Insert: {
          deal_id: string;
          contact_id: string;
          role?: string | null;
          created_at?: string;
        };
        Update: {
          deal_id?: string;
          contact_id?: string;
          role?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "deal_contacts_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deal_contacts_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
        ];
      };
      tasks: {
        Row: {
          id: string;
          deal_id: string | null;
          contact_id: string | null;
          assigned_to: string | null;
          task_type_id: string | null;
          priority_id: string | null;
          title: string;
          due_date: string | null;
          completed: boolean;
          completed_at: string | null;
          notes: string | null;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
          source: string;
          enrollment_id: string | null;
          cadence_step_no: number | null;
          automation_run_id: string | null;
          external_ref: string | null;
        };
        Insert: {
          id?: string;
          deal_id?: string | null;
          contact_id?: string | null;
          assigned_to?: string | null;
          task_type_id?: string | null;
          priority_id?: string | null;
          title: string;
          due_date?: string | null;
          completed?: boolean;
          completed_at?: string | null;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
          source?: string;
          enrollment_id?: string | null;
          cadence_step_no?: number | null;
          automation_run_id?: string | null;
          external_ref?: string | null;
        };
        Update: {
          id?: string;
          deal_id?: string | null;
          contact_id?: string | null;
          assigned_to?: string | null;
          task_type_id?: string | null;
          priority_id?: string | null;
          title?: string;
          due_date?: string | null;
          completed?: boolean;
          completed_at?: string | null;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
          source?: string;
          enrollment_id?: string | null;
          cadence_step_no?: number | null;
          automation_run_id?: string | null;
          external_ref?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tasks_automation_run_id_fkey";
            columns: ["automation_run_id"];
            isOneToOne: false;
            referencedRelation: "automation_runs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tasks_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tasks_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tasks_enrollment_id_fkey";
            columns: ["enrollment_id"];
            isOneToOne: false;
            referencedRelation: "cadence_enrollments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tasks_priority_id_fkey";
            columns: ["priority_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tasks_task_type_id_fkey";
            columns: ["task_type_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
        ];
      };
      activities: {
        Row: {
          id: string;
          deal_id: string | null;
          contact_id: string | null;
          user_id: string | null;
          activity_type: string;
          activity_date: string;
          summary: string | null;
          details: string | null;
          created_at: string;
          direction: string | null;
          channel: string | null;
          disposition_id: string | null;
          phone_id: string | null;
          session_id: string | null;
          enrollment_id: string | null;
          cadence_step_no: number | null;
          duration_seconds: number | null;
          is_pinned: boolean;
          external_ref: string | null;
          proposal_id: string | null;
        };
        Insert: {
          id?: string;
          deal_id?: string | null;
          contact_id?: string | null;
          user_id?: string | null;
          activity_type: string;
          activity_date?: string;
          summary?: string | null;
          details?: string | null;
          created_at?: string;
          direction?: string | null;
          channel?: string | null;
          disposition_id?: string | null;
          phone_id?: string | null;
          session_id?: string | null;
          enrollment_id?: string | null;
          cadence_step_no?: number | null;
          duration_seconds?: number | null;
          is_pinned?: boolean;
          external_ref?: string | null;
          proposal_id?: string | null;
        };
        Update: {
          id?: string;
          deal_id?: string | null;
          contact_id?: string | null;
          user_id?: string | null;
          activity_type?: string;
          activity_date?: string;
          summary?: string | null;
          details?: string | null;
          created_at?: string;
          direction?: string | null;
          channel?: string | null;
          disposition_id?: string | null;
          phone_id?: string | null;
          session_id?: string | null;
          enrollment_id?: string | null;
          cadence_step_no?: number | null;
          duration_seconds?: number | null;
          is_pinned?: boolean;
          external_ref?: string | null;
          proposal_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "activities_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_disposition_id_fkey";
            columns: ["disposition_id"];
            isOneToOne: false;
            referencedRelation: "dispositions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_enrollment_id_fkey";
            columns: ["enrollment_id"];
            isOneToOne: false;
            referencedRelation: "cadence_enrollments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_phone_id_fkey";
            columns: ["phone_id"];
            isOneToOne: false;
            referencedRelation: "contact_phones";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_proposal_id_fkey";
            columns: ["proposal_id"];
            isOneToOne: false;
            referencedRelation: "proposals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "follow_up_sessions";
            referencedColumns: ["id"];
          },
        ];
      };
      proposals: {
        Row: {
          id: string;
          deal_id: string | null;
          one_time_amount: number | null;
          proposal_date: string;
          proposal_status: string | null;
          counter_amount: number | null;
          notes: string | null;
          created_at: string;
          created_by: string | null;
          monthly_amount: number | null;
          term_months: number | null;
          document_url: string | null;
        };
        Insert: {
          id?: string;
          deal_id?: string | null;
          one_time_amount?: number | null;
          proposal_date?: string;
          proposal_status?: string | null;
          counter_amount?: number | null;
          notes?: string | null;
          created_at?: string;
          created_by?: string | null;
          monthly_amount?: number | null;
          term_months?: number | null;
          document_url?: string | null;
        };
        Update: {
          id?: string;
          deal_id?: string | null;
          one_time_amount?: number | null;
          proposal_date?: string;
          proposal_status?: string | null;
          counter_amount?: number | null;
          notes?: string | null;
          created_at?: string;
          created_by?: string | null;
          monthly_amount?: number | null;
          term_months?: number | null;
          document_url?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "proposals_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
        ];
      };
      documents: {
        Row: {
          id: string;
          deal_id: string | null;
          document_type: string | null;
          file_name: string;
          file_url: string | null;
          notes: string | null;
          uploaded_at: string;
          uploaded_by: string | null;
        };
        Insert: {
          id?: string;
          deal_id?: string | null;
          document_type?: string | null;
          file_name: string;
          file_url?: string | null;
          notes?: string | null;
          uploaded_at?: string;
          uploaded_by?: string | null;
        };
        Update: {
          id?: string;
          deal_id?: string | null;
          document_type?: string | null;
          file_name?: string;
          file_url?: string | null;
          notes?: string | null;
          uploaded_at?: string;
          uploaded_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "documents_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
        ];
      };
      contact_phones: {
        Row: {
          id: string;
          contact_id: string;
          phone_e164: string | null;
          raw: string;
          label: string;
          status: string;
          is_primary: boolean;
          source: string | null;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          contact_id: string;
          phone_e164?: string | null;
          raw: string;
          label?: string;
          status?: string;
          is_primary?: boolean;
          source?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Update: {
          id?: string;
          contact_id?: string;
          phone_e164?: string | null;
          raw?: string;
          label?: string;
          status?: string;
          is_primary?: boolean;
          source?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contact_phones_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
        ];
      };
      contact_emails: {
        Row: {
          id: string;
          contact_id: string;
          email: string;
          label: string;
          status: string;
          is_primary: boolean;
          source: string | null;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          contact_id: string;
          email: string;
          label?: string;
          status?: string;
          is_primary?: boolean;
          source?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Update: {
          id?: string;
          contact_id?: string;
          email?: string;
          label?: string;
          status?: string;
          is_primary?: boolean;
          source?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contact_emails_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
        ];
      };
      pipelines: {
        Row: {
          id: string;
          name: string;
          sort_order: number;
          is_default: boolean;
          is_archived: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          card_fields: Json;
        };
        Insert: {
          id?: string;
          name: string;
          sort_order?: number;
          is_default?: boolean;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          card_fields?: Json;
        };
        Update: {
          id?: string;
          name?: string;
          sort_order?: number;
          is_default?: boolean;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          card_fields?: Json;
        };
        Relationships: [];
      };
      pipeline_stages: {
        Row: {
          id: string;
          pipeline_id: string;
          label: string;
          sort_order: number;
          is_won: boolean;
          is_lost: boolean;
          is_contract: boolean;
          is_archived: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          probability: number | null;
        };
        Insert: {
          id?: string;
          pipeline_id: string;
          label: string;
          sort_order?: number;
          is_won?: boolean;
          is_lost?: boolean;
          is_contract?: boolean;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          probability?: number | null;
        };
        Update: {
          id?: string;
          pipeline_id?: string;
          label?: string;
          sort_order?: number;
          is_won?: boolean;
          is_lost?: boolean;
          is_contract?: boolean;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          probability?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "pipeline_stages_pipeline_id_fkey";
            columns: ["pipeline_id"];
            isOneToOne: false;
            referencedRelation: "pipelines";
            referencedColumns: ["id"];
          },
        ];
      };
      tags: {
        Row: {
          id: string;
          label: string;
          color: string | null;
          is_archived: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
        };
        Insert: {
          id?: string;
          label: string;
          color?: string | null;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Update: {
          id?: string;
          label?: string;
          color?: string | null;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      contact_tags: {
        Row: {
          contact_id: string;
          tag_id: string;
          created_at: string;
          created_by: string | null;
        };
        Insert: {
          contact_id: string;
          tag_id: string;
          created_at?: string;
          created_by?: string | null;
        };
        Update: {
          contact_id?: string;
          tag_id?: string;
          created_at?: string;
          created_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contact_tags_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contact_tags_tag_id_fkey";
            columns: ["tag_id"];
            isOneToOne: false;
            referencedRelation: "tags";
            referencedColumns: ["id"];
          },
        ];
      };
      deal_tags: {
        Row: {
          deal_id: string;
          tag_id: string;
          created_at: string;
          created_by: string | null;
        };
        Insert: {
          deal_id: string;
          tag_id: string;
          created_at?: string;
          created_by?: string | null;
        };
        Update: {
          deal_id?: string;
          tag_id?: string;
          created_at?: string;
          created_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "deal_tags_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deal_tags_tag_id_fkey";
            columns: ["tag_id"];
            isOneToOne: false;
            referencedRelation: "tags";
            referencedColumns: ["id"];
          },
        ];
      };
      field_definitions: {
        Row: {
          id: string;
          entity: string;
          key: string;
          label: string;
          field_type: string;
          options: Json;
          sort_order: number;
          is_archived: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
        };
        Insert: {
          id?: string;
          entity: string;
          key: string;
          label: string;
          field_type: string;
          options?: Json;
          sort_order?: number;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Update: {
          id?: string;
          entity?: string;
          key?: string;
          label?: string;
          field_type?: string;
          options?: Json;
          sort_order?: number;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      appointments: {
        Row: {
          id: string;
          title: string;
          appointment_type: string;
          status: string;
          starts_at: string;
          ends_at: string;
          time_zone: string;
          assigned_to: string;
          deal_id: string | null;
          contact_id: string | null;
          phone: string | null;
          location: string | null;
          notes: string | null;
          google_event_id: string | null;
          google_calendar_id: string | null;
          google_sync_status: string;
          google_sync_error: string | null;
          google_synced_at: string | null;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          title: string;
          appointment_type?: string;
          status?: string;
          starts_at: string;
          ends_at: string;
          time_zone?: string;
          assigned_to: string;
          deal_id?: string | null;
          contact_id?: string | null;
          phone?: string | null;
          location?: string | null;
          notes?: string | null;
          google_event_id?: string | null;
          google_calendar_id?: string | null;
          google_sync_status?: string;
          google_sync_error?: string | null;
          google_synced_at?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Update: {
          id?: string;
          title?: string;
          appointment_type?: string;
          status?: string;
          starts_at?: string;
          ends_at?: string;
          time_zone?: string;
          assigned_to?: string;
          deal_id?: string | null;
          contact_id?: string | null;
          phone?: string | null;
          location?: string | null;
          notes?: string | null;
          google_event_id?: string | null;
          google_calendar_id?: string | null;
          google_sync_status?: string;
          google_sync_error?: string | null;
          google_synced_at?: string | null;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "appointments_assigned_to_fkey";
            columns: ["assigned_to"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "appointments_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "appointments_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
        ];
      };
      automation_rules: {
        Row: {
          id: string;
          name: string;
          trigger_type: string;
          trigger_config: Json;
          conditions: Json;
          actions: Json;
          allow_reentry: boolean;
          is_active: boolean;
          sort_order: number;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
        };
        Insert: {
          id?: string;
          name: string;
          trigger_type: string;
          trigger_config?: Json;
          conditions?: Json;
          actions?: Json;
          allow_reentry?: boolean;
          is_active?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Update: {
          id?: string;
          name?: string;
          trigger_type?: string;
          trigger_config?: Json;
          conditions?: Json;
          actions?: Json;
          allow_reentry?: boolean;
          is_active?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "automation_rules_trigger_type_fkey";
            columns: ["trigger_type"];
            isOneToOne: false;
            referencedRelation: "automation_trigger_types";
            referencedColumns: ["key"];
          },
        ];
      };
      automation_run_steps: {
        Row: {
          id: string;
          run_id: string;
          step_no: number;
          action_type: string;
          status: string;
          result: Json;
          executed_at: string;
        };
        Insert: {
          id?: string;
          run_id: string;
          step_no: number;
          action_type: string;
          status: string;
          result?: Json;
          executed_at?: string;
        };
        Update: {
          id?: string;
          run_id?: string;
          step_no?: number;
          action_type?: string;
          status?: string;
          result?: Json;
          executed_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "automation_run_steps_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "automation_runs";
            referencedColumns: ["id"];
          },
        ];
      };
      automation_runs: {
        Row: {
          id: string;
          rule_id: string | null;
          deal_id: string | null;
          trigger_type: string;
          trigger_event: Json;
          status: string;
          skip_reason: string | null;
          started_at: string;
          finished_at: string | null;
        };
        Insert: {
          id?: string;
          rule_id?: string | null;
          deal_id?: string | null;
          trigger_type: string;
          trigger_event?: Json;
          status?: string;
          skip_reason?: string | null;
          started_at?: string;
          finished_at?: string | null;
        };
        Update: {
          id?: string;
          rule_id?: string | null;
          deal_id?: string | null;
          trigger_type?: string;
          trigger_event?: Json;
          status?: string;
          skip_reason?: string | null;
          started_at?: string;
          finished_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "automation_runs_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "automation_runs_rule_id_fkey";
            columns: ["rule_id"];
            isOneToOne: false;
            referencedRelation: "automation_rules";
            referencedColumns: ["id"];
          },
        ];
      };
      automation_trigger_types: {
        Row: {
          key: string;
          label: string;
          category: string;
          is_time_based: boolean;
          sort_order: number;
        };
        Insert: {
          key: string;
          label: string;
          category: string;
          is_time_based?: boolean;
          sort_order?: number;
        };
        Update: {
          key?: string;
          label?: string;
          category?: string;
          is_time_based?: boolean;
          sort_order?: number;
        };
        Relationships: [];
      };
      cadence_enrollments: {
        Row: {
          id: string;
          deal_id: string;
          cadence_id: string;
          current_step_no: number;
          status: string;
          anchor_at: string;
          started_at: string;
          ended_at: string | null;
          exit_reason: string | null;
          created_by: string | null;
        };
        Insert: {
          id?: string;
          deal_id: string;
          cadence_id: string;
          current_step_no?: number;
          status?: string;
          anchor_at?: string;
          started_at?: string;
          ended_at?: string | null;
          exit_reason?: string | null;
          created_by?: string | null;
        };
        Update: {
          id?: string;
          deal_id?: string;
          cadence_id?: string;
          current_step_no?: number;
          status?: string;
          anchor_at?: string;
          started_at?: string;
          ended_at?: string | null;
          exit_reason?: string | null;
          created_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "cadence_enrollments_cadence_id_fkey";
            columns: ["cadence_id"];
            isOneToOne: false;
            referencedRelation: "cadences";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "cadence_enrollments_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
        ];
      };
      cadence_steps: {
        Row: {
          id: string;
          cadence_id: string;
          step_no: number;
          offset_days: number;
          channel: string;
          task_type_id: string | null;
          title: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          cadence_id: string;
          step_no: number;
          offset_days: number;
          channel?: string;
          task_type_id?: string | null;
          title: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          cadence_id?: string;
          step_no?: number;
          offset_days?: number;
          channel?: string;
          task_type_id?: string | null;
          title?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "cadence_steps_cadence_id_fkey";
            columns: ["cadence_id"];
            isOneToOne: false;
            referencedRelation: "cadences";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "cadence_steps_task_type_id_fkey";
            columns: ["task_type_id"];
            isOneToOne: false;
            referencedRelation: "lookup_values";
            referencedColumns: ["id"];
          },
        ];
      };
      cadences: {
        Row: {
          id: string;
          name: string;
          anchor: string;
          is_default: boolean;
          is_archived: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          exit_on_outcome: boolean;
          exit_tags: string[];
        };
        Insert: {
          id?: string;
          name: string;
          anchor?: string;
          is_default?: boolean;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          exit_on_outcome?: boolean;
          exit_tags?: string[];
        };
        Update: {
          id?: string;
          name?: string;
          anchor?: string;
          is_default?: boolean;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          exit_on_outcome?: boolean;
          exit_tags?: string[];
        };
        Relationships: [];
      };
      calls: {
        Row: {
          id: string;
          call_sid: string;
          direction: string;
          context: string;
          deal_id: string | null;
          contact_id: string | null;
          phone_id: string | null;
          user_id: string | null;
          from_number: string | null;
          to_number: string | null;
          status: string;
          duration_seconds: number | null;
          started_at: string;
          ended_at: string | null;
          activity_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          call_sid: string;
          direction: string;
          context: string;
          deal_id?: string | null;
          contact_id?: string | null;
          phone_id?: string | null;
          user_id?: string | null;
          from_number?: string | null;
          to_number?: string | null;
          status?: string;
          duration_seconds?: number | null;
          started_at?: string;
          ended_at?: string | null;
          activity_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          call_sid?: string;
          direction?: string;
          context?: string;
          deal_id?: string | null;
          contact_id?: string | null;
          phone_id?: string | null;
          user_id?: string | null;
          from_number?: string | null;
          to_number?: string | null;
          status?: string;
          duration_seconds?: number | null;
          started_at?: string;
          ended_at?: string | null;
          activity_id?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "calls_activity_id_fkey";
            columns: ["activity_id"];
            isOneToOne: false;
            referencedRelation: "activities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "calls_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "calls_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "calls_phone_id_fkey";
            columns: ["phone_id"];
            isOneToOne: false;
            referencedRelation: "contact_phones";
            referencedColumns: ["id"];
          },
        ];
      };
      deal_stage_history: {
        Row: {
          id: string;
          deal_id: string;
          pipeline_id: string | null;
          from_stage_id: string | null;
          to_stage_id: string | null;
          changed_at: string;
          changed_by: string | null;
          is_backfill: boolean;
        };
        Insert: {
          id?: string;
          deal_id: string;
          pipeline_id?: string | null;
          from_stage_id?: string | null;
          to_stage_id?: string | null;
          changed_at?: string;
          changed_by?: string | null;
          is_backfill?: boolean;
        };
        Update: {
          id?: string;
          deal_id?: string;
          pipeline_id?: string | null;
          from_stage_id?: string | null;
          to_stage_id?: string | null;
          changed_at?: string;
          changed_by?: string | null;
          is_backfill?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "deal_stage_history_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deal_stage_history_from_stage_id_fkey";
            columns: ["from_stage_id"];
            isOneToOne: false;
            referencedRelation: "pipeline_stages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deal_stage_history_pipeline_id_fkey";
            columns: ["pipeline_id"];
            isOneToOne: false;
            referencedRelation: "pipelines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "deal_stage_history_to_stage_id_fkey";
            columns: ["to_stage_id"];
            isOneToOne: false;
            referencedRelation: "pipeline_stages";
            referencedColumns: ["id"];
          },
        ];
      };
      dispositions: {
        Row: {
          id: string;
          label: string;
          hotkey: string | null;
          color: string | null;
          sort_order: number;
          counts_as_attempt: boolean;
          counts_as_contact: boolean;
          counts_as_conversation: boolean;
          actions: Json;
          is_archived: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
        };
        Insert: {
          id?: string;
          label: string;
          hotkey?: string | null;
          color?: string | null;
          sort_order?: number;
          counts_as_attempt?: boolean;
          counts_as_contact?: boolean;
          counts_as_conversation?: boolean;
          actions?: Json;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Update: {
          id?: string;
          label?: string;
          hotkey?: string | null;
          color?: string | null;
          sort_order?: number;
          counts_as_attempt?: boolean;
          counts_as_contact?: boolean;
          counts_as_conversation?: boolean;
          actions?: Json;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      follow_up_sessions: {
        Row: {
          id: string;
          user_id: string | null;
          started_at: string;
          ended_at: string | null;
          filter: Json;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          started_at?: string;
          ended_at?: string | null;
          filter?: Json;
        };
        Update: {
          id?: string;
          user_id?: string | null;
          started_at?: string;
          ended_at?: string | null;
          filter?: Json;
        };
        Relationships: [];
      };
      inbound_events: {
        Row: {
          id: string;
          source: string;
          payload: Json;
          payload_hash: string;
          result: Json | null;
          error: string | null;
          received_at: string;
        };
        Insert: {
          id?: string;
          source: string;
          payload: Json;
          payload_hash: string;
          result?: Json | null;
          error?: string | null;
          received_at?: string;
        };
        Update: {
          id?: string;
          source?: string;
          payload?: Json;
          payload_hash?: string;
          result?: Json | null;
          error?: string | null;
          received_at?: string;
        };
        Relationships: [];
      };
      lead_routes: {
        Row: {
          id: string;
          sort_order: number;
          match: string;
          tag: string | null;
          stage_id: string;
          cadence_id: string | null;
          record_proposal: string | null;
          is_fallback: boolean;
          is_active: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
        };
        Insert: {
          id?: string;
          sort_order?: number;
          match?: string;
          tag?: string | null;
          stage_id: string;
          cadence_id?: string | null;
          record_proposal?: string | null;
          is_fallback?: boolean;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Update: {
          id?: string;
          sort_order?: number;
          match?: string;
          tag?: string | null;
          stage_id?: string;
          cadence_id?: string | null;
          record_proposal?: string | null;
          is_fallback?: boolean;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "lead_routes_cadence_id_fkey";
            columns: ["cadence_id"];
            isOneToOne: false;
            referencedRelation: "cadences";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "lead_routes_stage_id_fkey";
            columns: ["stage_id"];
            isOneToOne: false;
            referencedRelation: "pipeline_stages";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: {
          id: string;
          user_id: string | null;
          title: string;
          body: string | null;
          deal_id: string | null;
          run_id: string | null;
          read_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          title: string;
          body?: string | null;
          deal_id?: string | null;
          run_id?: string | null;
          read_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string | null;
          title?: string;
          body?: string | null;
          deal_id?: string | null;
          run_id?: string | null;
          read_at?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "automation_runs";
            referencedColumns: ["id"];
          },
        ];
      };
      saved_views: {
        Row: {
          id: string;
          entity: string;
          name: string;
          filters: Json;
          sort: Json;
          columns: Json;
          pipeline_id: string | null;
          is_shared: boolean;
          sort_order: number;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          entity?: string;
          name: string;
          filters?: Json;
          sort?: Json;
          columns?: Json;
          pipeline_id?: string | null;
          is_shared?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Update: {
          id?: string;
          entity?: string;
          name?: string;
          filters?: Json;
          sort?: Json;
          columns?: Json;
          pipeline_id?: string | null;
          is_shared?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
          deleted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "saved_views_pipeline_id_fkey";
            columns: ["pipeline_id"];
            isOneToOne: false;
            referencedRelation: "pipelines";
            referencedColumns: ["id"];
          },
        ];
      };
      scheduled_jobs: {
        Row: {
          id: string;
          run_at: string;
          kind: string;
          payload: Json;
          status: string;
          attempts: number;
          last_error: string | null;
          deal_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          run_at: string;
          kind: string;
          payload?: Json;
          status?: string;
          attempts?: number;
          last_error?: string | null;
          deal_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          run_at?: string;
          kind?: string;
          payload?: Json;
          status?: string;
          attempts?: number;
          last_error?: string | null;
          deal_id?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "scheduled_jobs_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
        ];
      };
      sms_messages: {
        Row: {
          id: string;
          direction: string;
          deal_id: string | null;
          contact_id: string | null;
          phone_id: string | null;
          user_id: string | null;
          from_number: string;
          to_number: string;
          body: string;
          status: string;
          source: string;
          template_id: string | null;
          scheduled_for: string;
          twilio_sid: string | null;
          segments: number | null;
          error_code: number | null;
          error_message: string | null;
          activity_id: string | null;
          read_at: string | null;
          created_at: string;
          sent_at: string | null;
          delivered_at: string | null;
          updated_at: string;
        };
        Insert: {
          id?: string;
          direction: string;
          deal_id?: string | null;
          contact_id?: string | null;
          phone_id?: string | null;
          user_id?: string | null;
          from_number: string;
          to_number: string;
          body: string;
          status: string;
          source?: string;
          template_id?: string | null;
          scheduled_for?: string;
          twilio_sid?: string | null;
          segments?: number | null;
          error_code?: number | null;
          error_message?: string | null;
          activity_id?: string | null;
          read_at?: string | null;
          created_at?: string;
          sent_at?: string | null;
          delivered_at?: string | null;
          updated_at?: string;
        };
        Update: {
          id?: string;
          direction?: string;
          deal_id?: string | null;
          contact_id?: string | null;
          phone_id?: string | null;
          user_id?: string | null;
          from_number?: string;
          to_number?: string;
          body?: string;
          status?: string;
          source?: string;
          template_id?: string | null;
          scheduled_for?: string;
          twilio_sid?: string | null;
          segments?: number | null;
          error_code?: number | null;
          error_message?: string | null;
          activity_id?: string | null;
          read_at?: string | null;
          created_at?: string;
          sent_at?: string | null;
          delivered_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "sms_messages_activity_id_fkey";
            columns: ["activity_id"];
            isOneToOne: false;
            referencedRelation: "activities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sms_messages_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sms_messages_deal_id_fkey";
            columns: ["deal_id"];
            isOneToOne: false;
            referencedRelation: "deals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sms_messages_phone_id_fkey";
            columns: ["phone_id"];
            isOneToOne: false;
            referencedRelation: "contact_phones";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sms_messages_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "sms_templates";
            referencedColumns: ["id"];
          },
        ];
      };
      sms_templates: {
        Row: {
          id: string;
          name: string;
          body: string;
          sort_order: number;
          is_active: boolean;
          created_at: string;
          updated_at: string;
          created_by: string | null;
          updated_by: string | null;
        };
        Insert: {
          id?: string;
          name: string;
          body: string;
          sort_order?: number;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Update: {
          id?: string;
          name?: string;
          body?: string;
          sort_order?: number;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
          created_by?: string | null;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      team_invites: {
        Row: {
          email: string;
          full_name: string | null;
          role: string;
          invited_by: string | null;
          created_at: string;
          used_at: string | null;
        };
        Insert: {
          email: string;
          full_name?: string | null;
          role?: string;
          invited_by?: string | null;
          created_at?: string;
          used_at?: string | null;
        };
        Update: {
          email?: string;
          full_name?: string | null;
          role?: string;
          invited_by?: string | null;
          created_at?: string;
          used_at?: string | null;
        };
        Relationships: [];
      };
    };
    Views: {
      deal_financials: {
        Row: {
          deal_id: string | null;
          projected_gross_spread: number | null;
          realized_revenue: number | null;
        };
        Relationships: [];
      };
      deal_stage_times: {
        Row: {
          deal_id: string;
          stage_id: string | null;
          entered_stage_at: string | null;
          days_in_stage: number | null;
          is_backfill: boolean | null;
        };
        Relationships: [];
      };
      deals_missing_next_step: {
        Row: {
          deal_id: string;
          primary_contact_id: string | null;
          stage_id: string | null;
          last_contact_date: string | null;
        };
        Relationships: [];
      };
      deal_touch_stats: {
        Row: {
          deal_id: string;
          attempts: number;
          calls: number;
          sms_sent: number;
          voicemails: number;
          contacts: number;
          conversations: number;
          first_touch_at: string | null;
          last_touch_at: string | null;
        };
        Relationships: [];
      };
      deal_badges: {
        Row: {
          deal_id: string;
          days_in_stage: number | null;
          days_since_contact: number | null;
          needs_next_step: boolean;
          is_stale: boolean;
          is_new: boolean;
          has_overdue_task: boolean;
        };
        Relationships: [];
      };
      tag_usage: {
        Row: {
          id: string;
          label: string;
          color: string | null;
          created_at: string;
          deal_count: number;
          last_seen: string | null;
        };
        Relationships: [];
      };
      cadence_stats: {
        Row: {
          cadence_id: string;
          active: number;
          completed: number;
          exited: number;
          steps: number;
        };
        Relationships: [];
      };
    };
    Functions: {
      // phone add-on (0020)
      queue_sms: {
        Args: {
          p_deal: string;
          p_phone: string;
          p_body: string;
          p_template?: string | null;
          p_scheduled_for?: string | null;
          p_source?: string;
        };
        Returns: Json;
      };
      mark_sms_read: {
        Args: { p_deal: string };
        Returns: number;
      };
      set_team_number: {
        Args: { p_user: string; p_number: string };
        Returns: string | null;
      };
      set_on_clock: {
        Args: { p_on: boolean };
        Returns: undefined;
      };
      clock_heartbeat: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      link_call_activity: {
        Args: { p_deal: string; p_activity: string };
        Returns: number;
      };
      count_matching_deals: {
        Args: { p_conditions: Json };
        Returns: number;
      };
      explain_conditions: {
        Args: { p_deal: string; p_conditions: Json };
        Returns: Json;
      };
      test_rule: {
        Args: { p_rule: string; p_deal: string };
        Returns: Json;
      };
      count_rule_backfill: {
        Args: { p_rule: string };
        Returns: number;
      };
      run_rule_on_matches: {
        Args: { p_rule: string; p_limit?: number };
        Returns: Json;
      };
      run_rule_on_deals: {
        Args: { p_rule: string; p_deals: string[] };
        Returns: Json;
      };
      run_due_jobs: {
        Args: { p_limit?: number };
        Returns: number;
      };
      automation_health: {
        Args: Record<string, never>;
        Returns: Json;
      };
      kpi_stage_weekly: {
        Args: { p_stage: string; p_weeks?: number };
        Returns: { week_start: string; entered: number; new_leads: number }[];
      };
      normalize_phone_e164: {
        Args: { p_raw: string };
        Returns: string | null;
      };
      purge_all_leads: {
        Args: Record<string, never>;
        Returns: {
          deals_deleted: number;
          contacts_deleted: number;
          tasks_deleted: number;
          activities_deleted: number;
        };
      };
      apply_actions: {
        Args: { p_deal: string; p_actions: Json; p_ctx?: Json };
        Returns: Json;
      };
      enroll_deal: {
        Args: { p_deal: string; p_cadence?: string | null };
        Returns: string;
      };
      log_disposition: {
        Args: {
          p_deal: string;
          p_disposition: string;
          p_task?: string | null;
          p_phone?: string | null;
          p_session?: string | null;
          p_notes?: string | null;
        };
        Returns: Json;
      };
      fire_automation: {
        Args: { p_trigger: string; p_deal: string; p_event?: Json };
        Returns: number;
      };
      run_daily_maintenance: {
        Args: Record<string, never>;
        Returns: Json;
      };
      ingest_lead: {
        Args: { p_payload: Json };
        Returns: Json;
      };
      kpi_funnel: {
        Args: { p_pipeline: string; p_from: string; p_to: string };
        Returns: {
          stage_id: string;
          label: string;
          sort_order: number;
          entered: number;
          cumulative_pct: number | null;
          step_pct: number | null;
        }[];
      };
      kpi_lead_source: {
        Args: { p_from: string; p_to: string };
        Returns: {
          source: string;
          total: number;
          open: number;
          won: number;
          lost: number;
          win_pct: number | null;
        }[];
      };
      kpi_activity: {
        Args: { p_from: string; p_to: string };
        Returns: {
          user_id: string | null;
          attempts: number;
          calls: number;
          sms: number;
          emails: number;
          contacts: number;
          conversations: number;
          talk_seconds: number;
        }[];
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
}

type PublicSchema = Database["public"];

export type Tables<T extends keyof PublicSchema["Tables"]> =
  PublicSchema["Tables"][T]["Row"];
export type TablesInsert<T extends keyof PublicSchema["Tables"]> =
  PublicSchema["Tables"][T]["Insert"];
export type TablesUpdate<T extends keyof PublicSchema["Tables"]> =
  PublicSchema["Tables"][T]["Update"];
export type Views<T extends keyof PublicSchema["Views"]> =
  PublicSchema["Views"][T]["Row"];
