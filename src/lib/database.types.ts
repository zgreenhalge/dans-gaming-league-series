export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      background_jobs: {
        Row: {
          created_at: string
          error_message: string | null
          finished_at: string | null
          gh_run_id: number | null
          gh_run_url: string | null
          id: number
          job_type: string
          map_id: number | null
          match_id: number | null
          requested_by: number | null
          stage: string | null
          started_at: string | null
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          error_message?: string | null
          finished_at?: string | null
          gh_run_id?: number | null
          gh_run_url?: string | null
          id?: never
          job_type: string
          map_id?: number | null
          match_id?: number | null
          requested_by?: number | null
          stage?: string | null
          started_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          error_message?: string | null
          finished_at?: string | null
          gh_run_id?: number | null
          gh_run_url?: string | null
          id?: never
          job_type?: string
          map_id?: number | null
          match_id?: number | null
          requested_by?: number | null
          stage?: string | null
          started_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "background_jobs_map_id_fkey"
            columns: ["map_id"]
            isOneToOne: false
            referencedRelation: "maps"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "background_jobs_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "background_jobs_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "background_jobs_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      config_set_files: {
        Row: {
          config_set_id: number
          content: string
          id: number
          remote_path: string
        }
        Insert: {
          config_set_id: number
          content: string
          id?: number
          remote_path: string
        }
        Update: {
          config_set_id?: number
          content?: string
          id?: number
          remote_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "config_set_files_config_set_id_fkey"
            columns: ["config_set_id"]
            isOneToOne: false
            referencedRelation: "config_sets"
            referencedColumns: ["id"]
          },
        ]
      }
      config_sets: {
        Row: {
          created_at: string
          cs2_settings: Json
          id: number
          key: string
          label: string
          server_settings: Json
          updated_at: string
        }
        Insert: {
          created_at?: string
          cs2_settings?: Json
          id?: number
          key: string
          label: string
          server_settings?: Json
          updated_at?: string
        }
        Update: {
          created_at?: string
          cs2_settings?: Json
          id?: number
          key?: string
          label?: string
          server_settings?: Json
          updated_at?: string
        }
        Relationships: []
      }
      data_version: {
        Row: {
          id: number
          version: number
        }
        Insert: {
          id?: number
          version?: number
        }
        Update: {
          id?: number
          version?: number
        }
        Relationships: []
      }
      gauntlet_pod_slots: {
        Row: {
          id: number
          player_id: number | null
          pod_id: number
          slot_index: number
          source_kind: string
          source_pod_id: number | null
          source_seed: number | null
        }
        Insert: {
          id?: number
          player_id?: number | null
          pod_id: number
          slot_index: number
          source_kind: string
          source_pod_id?: number | null
          source_seed?: number | null
        }
        Update: {
          id?: number
          player_id?: number | null
          pod_id?: number
          slot_index?: number
          source_kind?: string
          source_pod_id?: number | null
          source_seed?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "gauntlet_pod_slots_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "gauntlet_pod_slots_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gauntlet_pod_slots_pod_id_fkey"
            columns: ["pod_id"]
            isOneToOne: false
            referencedRelation: "gauntlet_pods"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gauntlet_pod_slots_source_pod_id_fkey"
            columns: ["source_pod_id"]
            isOneToOne: false
            referencedRelation: "gauntlet_pods"
            referencedColumns: ["id"]
          },
        ]
      }
      gauntlet_pods: {
        Row: {
          advance_rule: string
          id: number
          is_final: boolean
          match1_id: number | null
          match2_id: number | null
          pod_index: number
          round_number: number
          season_id: number
          week_id: number | null
        }
        Insert: {
          advance_rule: string
          id?: number
          is_final?: boolean
          match1_id?: number | null
          match2_id?: number | null
          pod_index: number
          round_number: number
          season_id: number
          week_id?: number | null
        }
        Update: {
          advance_rule?: string
          id?: number
          is_final?: boolean
          match1_id?: number | null
          match2_id?: number | null
          pod_index?: number
          round_number?: number
          season_id?: number
          week_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "gauntlet_pods_match1_id_fkey"
            columns: ["match1_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gauntlet_pods_match2_id_fkey"
            columns: ["match2_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gauntlet_pods_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gauntlet_pods_week_id_fkey"
            columns: ["week_id"]
            isOneToOne: false
            referencedRelation: "weeks"
            referencedColumns: ["id"]
          },
        ]
      }
      live_match_score: {
        Row: {
          match_id: number
          round: number | null
          shirts_score: number
          skins_score: number
          updated_at: string
        }
        Insert: {
          match_id: number
          round?: number | null
          shirts_score: number
          skins_score: number
          updated_at?: string
        }
        Update: {
          match_id?: number
          round?: number | null
          shirts_score?: number
          skins_score?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "live_match_score_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: true
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      maps: {
        Row: {
          id: number
          image_url: string | null
          name: string
          radar_image_url: string | null
          radar_pos_x: number | null
          radar_pos_y: number | null
          radar_scale: number | null
          radar_source: string | null
          slug: string
          workshop_url: string | null
        }
        Insert: {
          id?: number
          image_url?: string | null
          name: string
          radar_image_url?: string | null
          radar_pos_x?: number | null
          radar_pos_y?: number | null
          radar_scale?: number | null
          radar_source?: string | null
          slug: string
          workshop_url?: string | null
        }
        Update: {
          id?: number
          image_url?: string | null
          name?: string
          radar_image_url?: string | null
          radar_pos_x?: number | null
          radar_pos_y?: number | null
          radar_scale?: number | null
          radar_source?: string | null
          slug?: string
          workshop_url?: string | null
        }
        Relationships: []
      }
      match_damage_events: {
        Row: {
          attacker_player_match_stats_id: number | null
          damage: number
          hitgroup: string
          id: number
          match_id: number
          round_number: number
          tick: number
          victim_player_match_stats_id: number
          weapon: string
        }
        Insert: {
          attacker_player_match_stats_id?: number | null
          damage: number
          hitgroup: string
          id?: never
          match_id: number
          round_number: number
          tick: number
          victim_player_match_stats_id: number
          weapon: string
        }
        Update: {
          attacker_player_match_stats_id?: number | null
          damage?: number
          hitgroup?: string
          id?: never
          match_id?: number
          round_number?: number
          tick?: number
          victim_player_match_stats_id?: number
          weapon?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_damage_events_attacker_fkey"
            columns: ["attacker_player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_damage_events_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_damage_events_victim_fkey"
            columns: ["victim_player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
        ]
      }
      match_discord_state: {
        Row: {
          event_id: string | null
          match_id: number
          message_checkpoint: string | null
          notification_message_id: string | null
          reminder_sent_at: string | null
          thread_id: string | null
        }
        Insert: {
          event_id?: string | null
          match_id: number
          message_checkpoint?: string | null
          notification_message_id?: string | null
          reminder_sent_at?: string | null
          thread_id?: string | null
        }
        Update: {
          event_id?: string | null
          match_id?: number
          message_checkpoint?: string | null
          notification_message_id?: string | null
          reminder_sent_at?: string | null
          thread_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "match_discord_state_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: true
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      match_kills: {
        Row: {
          assister_player_match_stats_id: number | null
          attacker_player_match_stats_id: number | null
          blind_kill: boolean
          headshot: boolean
          id: number
          is_teamkill: boolean
          match_id: number
          midair: boolean
          noscope: boolean
          round_number: number
          tick: number
          victim_player_match_stats_id: number
          wallbang: boolean
          weapon: string
        }
        Insert: {
          assister_player_match_stats_id?: number | null
          attacker_player_match_stats_id?: number | null
          blind_kill?: boolean
          headshot?: boolean
          id?: never
          is_teamkill?: boolean
          match_id: number
          midair?: boolean
          noscope?: boolean
          round_number: number
          tick: number
          victim_player_match_stats_id: number
          wallbang?: boolean
          weapon: string
        }
        Update: {
          assister_player_match_stats_id?: number | null
          attacker_player_match_stats_id?: number | null
          blind_kill?: boolean
          headshot?: boolean
          id?: never
          is_teamkill?: boolean
          match_id?: number
          midair?: boolean
          noscope?: boolean
          round_number?: number
          tick?: number
          victim_player_match_stats_id?: number
          wallbang?: boolean
          weapon?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_kills_assister_fkey"
            columns: ["assister_player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_kills_attacker_fkey"
            columns: ["attacker_player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_kills_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_kills_victim_fkey"
            columns: ["victim_player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
        ]
      }
      match_round_economy: {
        Row: {
          economy_type: string
          equipment_value: number
          id: number
          match_id: number
          player_match_stats_id: number
          round_number: number
        }
        Insert: {
          economy_type: string
          equipment_value: number
          id?: never
          match_id: number
          player_match_stats_id: number
          round_number: number
        }
        Update: {
          economy_type?: string
          equipment_value?: number
          id?: never
          match_id?: number
          player_match_stats_id?: number
          round_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "match_round_economy_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_round_economy_player_fkey"
            columns: ["player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
        ]
      }
      match_rounds: {
        Row: {
          id: number
          match_id: number
          round_number: number
          shirts_side: string
          win_reason: string | null
          winner_side: string
        }
        Insert: {
          id?: never
          match_id: number
          round_number: number
          shirts_side: string
          win_reason?: string | null
          winner_side: string
        }
        Update: {
          id?: never
          match_id?: number
          round_number?: number
          shirts_side?: string
          win_reason?: string | null
          winner_side?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_rounds_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      match_server_state: {
        Row: {
          connect_string: string | null
          dathost_server_id: string | null
          match_id: number
          server_started_at: string | null
          server_state: string
          teardown_at: string | null
        }
        Insert: {
          connect_string?: string | null
          dathost_server_id?: string | null
          match_id: number
          server_started_at?: string | null
          server_state?: string
          teardown_at?: string | null
        }
        Update: {
          connect_string?: string | null
          dathost_server_id?: string | null
          match_id?: number
          server_started_at?: string | null
          server_state?: string
          teardown_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "match_server_state_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: true
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      match_utility_throws: {
        Row: {
          blind_duration: number
          blinded_player_match_stats_id: number
          flasher_player_match_stats_id: number
          id: number
          match_id: number
          round_number: number
          tick: number
        }
        Insert: {
          blind_duration: number
          blinded_player_match_stats_id: number
          flasher_player_match_stats_id: number
          id?: never
          match_id: number
          round_number: number
          tick: number
        }
        Update: {
          blind_duration?: number
          blinded_player_match_stats_id?: number
          flasher_player_match_stats_id?: number
          id?: never
          match_id?: number
          round_number?: number
          tick?: number
        }
        Relationships: [
          {
            foreignKeyName: "match_utility_throws_blinded_fkey"
            columns: ["blinded_player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_utility_throws_flasher_fkey"
            columns: ["flasher_player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_utility_throws_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      matches: {
        Row: {
          final_score: string | null
          id: number
          is_feature_match: boolean
          is_playoff_game: boolean | null
          match_number: number
          pod_number: number | null
          division: number | null
          skins_pick: string | null
          pre_match_win_prob: number | null
          pre_match_win_prob_formula_version: string | null
          recording_url: string | null
          replay_status: string
          ot_rounds_per_half: number | null
          round_history: Json | null
          scrim_night_id: number | null
          scrim_revision: number
          scrim_side_choice: string | null
          scrim_workshop_id: string | null
          scheduled_at: string | null
          shirts_ban: string | null
          shirts_ban2: string | null
          shirts_pick: string | null
          skins_ban1: string | null
          skins_ban2: string | null
          skins_starting_side: string | null
          week_id: number | null
        }
        Insert: {
          final_score?: string | null
          id?: number
          is_feature_match?: boolean
          is_playoff_game?: boolean | null
          match_number: number
          pod_number?: number | null
          division?: number | null
          skins_pick?: string | null
          pre_match_win_prob?: number | null
          pre_match_win_prob_formula_version?: string | null
          recording_url?: string | null
          replay_status?: string
          ot_rounds_per_half?: number | null
          round_history?: Json | null
          scrim_night_id?: number | null
          scrim_revision?: number
          scrim_side_choice?: string | null
          scrim_workshop_id?: string | null
          scheduled_at?: string | null
          shirts_ban?: string | null
          shirts_ban2?: string | null
          shirts_pick?: string | null
          skins_ban1?: string | null
          skins_ban2?: string | null
          skins_starting_side?: string | null
          week_id?: number | null
        }
        Update: {
          final_score?: string | null
          id?: number
          is_feature_match?: boolean
          is_playoff_game?: boolean | null
          match_number?: number
          pod_number?: number | null
          division?: number | null
          skins_pick?: string | null
          pre_match_win_prob?: number | null
          pre_match_win_prob_formula_version?: string | null
          recording_url?: string | null
          replay_status?: string
          ot_rounds_per_half?: number | null
          round_history?: Json | null
          scrim_night_id?: number | null
          scrim_revision?: number
          scrim_side_choice?: string | null
          scrim_workshop_id?: string | null
          scheduled_at?: string | null
          shirts_ban?: string | null
          shirts_ban2?: string | null
          shirts_pick?: string | null
          skins_ban1?: string | null
          skins_ban2?: string | null
          skins_starting_side?: string | null
          week_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "matches_scrim_night_id_fkey"
            columns: ["scrim_night_id"]
            isOneToOne: false
            referencedRelation: "scrim_nights"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matches_week_id_fkey"
            columns: ["week_id"]
            isOneToOne: false
            referencedRelation: "weeks"
            referencedColumns: ["id"]
          },
        ]
      }
      ops_errors: {
        Row: {
          dismissed_at: string | null
          entity_id: number
          entity_type: string
          id: number
          message: string
          occurred_at: string
          operation: string
        }
        Insert: {
          dismissed_at?: string | null
          entity_id?: number
          entity_type: string
          id?: number
          message: string
          occurred_at?: string
          operation: string
        }
        Update: {
          dismissed_at?: string | null
          entity_id?: number
          entity_type?: string
          id?: number
          message?: string
          occurred_at?: string
          operation?: string
        }
        Relationships: []
      }
      player_current_ratings: {
        Row: {
          ehog_v1: number | null
          player_id: number
          updated_at: string
        }
        Insert: {
          ehog_v1?: number | null
          player_id: number
          updated_at?: string
        }
        Update: {
          ehog_v1?: number | null
          player_id?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "player_current_ratings_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: true
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "player_current_ratings_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: true
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      player_match_economy_stats: {
        Row: {
          damage_dealt: number
          economy_type: string
          headshot_hits: number
          id: number
          match_id: number
          player_match_stats_id: number
          rounds_played: number
          shots_fired: number
          shots_hit: number
        }
        Insert: {
          damage_dealt?: number
          economy_type: string
          headshot_hits?: number
          id?: never
          match_id: number
          player_match_stats_id: number
          rounds_played?: number
          shots_fired?: number
          shots_hit?: number
        }
        Update: {
          damage_dealt?: number
          economy_type?: string
          headshot_hits?: number
          id?: never
          match_id?: number
          player_match_stats_id?: number
          rounds_played?: number
          shots_fired?: number
          shots_hit?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_match_economy_stats_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_match_economy_stats_player_match_stats_id_fkey"
            columns: ["player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
        ]
      }
      player_match_sabremetrics: {
        Row: {
          counter_strafe_good_shots: number
          counter_strafe_shots: number
          ct_smokes_thrown: number
          damage_ct: number
          damage_t: number
          defuses: number
          flashes_thrown: number
          he_damage: number
          he_thrown: number
          headshot_hits_no_awp: number
          kast_rounds: number
          plants: number
          player_match_stats_id: number
          reloads_total: number
          rounds_dropped_on_reload_total: number
          shots_hit_no_awp: number
          smokes_blocking_push: number
          spray_shots_fired: number
          spray_shots_hit: number
          trade_kill_attempts: number
          trade_kill_opportunities: number
          trade_kill_successes: number
          traded_death_attempts: number
          traded_death_opportunities: number
          traded_death_successes: number
          unused_util_value_on_death_total: number
          utility_damage: number
        }
        Insert: {
          counter_strafe_good_shots?: number
          counter_strafe_shots?: number
          ct_smokes_thrown?: number
          damage_ct?: number
          damage_t?: number
          defuses?: number
          flashes_thrown?: number
          he_damage?: number
          he_thrown?: number
          headshot_hits_no_awp?: number
          kast_rounds?: number
          plants?: number
          player_match_stats_id: number
          reloads_total?: number
          rounds_dropped_on_reload_total?: number
          shots_hit_no_awp?: number
          smokes_blocking_push?: number
          spray_shots_fired?: number
          spray_shots_hit?: number
          trade_kill_attempts?: number
          trade_kill_opportunities?: number
          trade_kill_successes?: number
          traded_death_attempts?: number
          traded_death_opportunities?: number
          traded_death_successes?: number
          unused_util_value_on_death_total?: number
          utility_damage?: number
        }
        Update: {
          counter_strafe_good_shots?: number
          counter_strafe_shots?: number
          ct_smokes_thrown?: number
          damage_ct?: number
          damage_t?: number
          defuses?: number
          flashes_thrown?: number
          he_damage?: number
          he_thrown?: number
          headshot_hits_no_awp?: number
          kast_rounds?: number
          plants?: number
          player_match_stats_id?: number
          reloads_total?: number
          rounds_dropped_on_reload_total?: number
          shots_hit_no_awp?: number
          smokes_blocking_push?: number
          spray_shots_fired?: number
          spray_shots_hit?: number
          trade_kill_attempts?: number
          trade_kill_opportunities?: number
          trade_kill_successes?: number
          traded_death_attempts?: number
          traded_death_opportunities?: number
          traded_death_successes?: number
          unused_util_value_on_death_total?: number
          utility_damage?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_match_sabremetrics_player_match_stats_id_fkey"
            columns: ["player_match_stats_id"]
            isOneToOne: true
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
        ]
      }
      player_match_stats: {
        Row: {
          adr: number
          assists: number
          damage: number
          deaths: number
          faction: Database["public"]["Enums"]["faction_side_type"]
          id: number
          is_win: boolean
          kills: number
          match_id: number | null
          player_id: number | null
          rounds_played: number
          rounds_won: number
        }
        Insert: {
          adr?: number
          assists?: number
          damage?: number
          deaths?: number
          faction: Database["public"]["Enums"]["faction_side_type"]
          id?: number
          is_win?: boolean
          kills?: number
          match_id?: number | null
          player_id?: number | null
          rounds_played?: number
          rounds_won?: number
        }
        Update: {
          adr?: number
          assists?: number
          damage?: number
          deaths?: number
          faction?: Database["public"]["Enums"]["faction_side_type"]
          id?: number
          is_win?: boolean
          kills?: number
          match_id?: number | null
          player_id?: number | null
          rounds_played?: number
          rounds_won?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_match_stats_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_match_stats_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "player_match_stats_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      player_match_weapon_stats: {
        Row: {
          damage_dealt: number
          headshot_hits: number
          id: number
          match_id: number
          player_match_stats_id: number
          rounds_played: number
          shots_fired: number
          shots_hit: number
          weapon: string
        }
        Insert: {
          damage_dealt?: number
          headshot_hits?: number
          id?: never
          match_id: number
          player_match_stats_id: number
          rounds_played?: number
          shots_fired?: number
          shots_hit?: number
          weapon: string
        }
        Update: {
          damage_dealt?: number
          headshot_hits?: number
          id?: never
          match_id?: number
          player_match_stats_id?: number
          rounds_played?: number
          shots_fired?: number
          shots_hit?: number
          weapon?: string
        }
        Relationships: [
          {
            foreignKeyName: "player_match_weapon_stats_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_match_weapon_stats_player_match_stats_id_fkey"
            columns: ["player_match_stats_id"]
            isOneToOne: false
            referencedRelation: "player_match_stats"
            referencedColumns: ["id"]
          },
        ]
      }
      player_name_history: {
        Row: {
          changed_at: string
          id: number
          new_name: string
          old_name: string
          player_id: number
        }
        Insert: {
          changed_at?: string
          id?: never
          new_name: string
          old_name: string
          player_id: number
        }
        Update: {
          changed_at?: string
          id?: never
          new_name?: string
          old_name?: string
          player_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_name_history_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "player_name_history_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      player_rating_history: {
        Row: {
          computed_at: string
          ehog_rating: number
          formula_version: string
          id: number
          match_id: number
          mu: number
          player_id: number
          rating_delta: number
          sequence_index: number
          sigma: number
          skill_rating_weight: number
        }
        Insert: {
          computed_at?: string
          ehog_rating: number
          formula_version?: string
          id?: never
          match_id: number
          mu: number
          player_id: number
          rating_delta?: number
          sequence_index: number
          sigma: number
          skill_rating_weight?: number
        }
        Update: {
          computed_at?: string
          ehog_rating?: number
          formula_version?: string
          id?: never
          match_id?: number
          mu?: number
          player_id?: number
          rating_delta?: number
          sequence_index?: number
          sigma?: number
          skill_rating_weight?: number
        }
        Relationships: [
          {
            foreignKeyName: "player_rating_history_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "player_rating_history_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "player_rating_history_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      players: {
        Row: {
          discord_id: string | null
          discord_name_role_id: string | null
          id: number
          is_admin: boolean
          name: string
          name_changed_at: string | null
          seed_ehog: number | null
          steam_avatar_url: string | null
          steam_id: string | null
          steam_nickname: string | null
          steam_refreshed_at: string | null
        }
        Insert: {
          discord_id?: string | null
          discord_name_role_id?: string | null
          id?: number
          is_admin?: boolean
          name: string
          name_changed_at?: string | null
          seed_ehog?: number | null
          steam_avatar_url?: string | null
          steam_id?: string | null
          steam_nickname?: string | null
          steam_refreshed_at?: string | null
        }
        Update: {
          discord_id?: string | null
          discord_name_role_id?: string | null
          id?: number
          is_admin?: boolean
          name?: string
          name_changed_at?: string | null
          seed_ehog?: number | null
          steam_avatar_url?: string | null
          steam_id?: string | null
          steam_nickname?: string | null
          steam_refreshed_at?: string | null
        }
        Relationships: []
      }
      scrim_night_discord_state: {
        Row: {
          announcement_message_id: string | null
          end_sync_at: string | null
          finalized_at: string | null
          night_id: number
          reminder_message_id: string | null
          reminder_sent_at: string | null
        }
        Insert: {
          announcement_message_id?: string | null
          end_sync_at?: string | null
          finalized_at?: string | null
          night_id: number
          reminder_message_id?: string | null
          reminder_sent_at?: string | null
        }
        Update: {
          announcement_message_id?: string | null
          end_sync_at?: string | null
          finalized_at?: string | null
          night_id?: number
          reminder_message_id?: string | null
          reminder_sent_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "scrim_night_discord_state_night_id_fkey"
            columns: ["night_id"]
            isOneToOne: true
            referencedRelation: "scrim_nights"
            referencedColumns: ["id"]
          },
        ]
      }
      scrim_nights: {
        Row: {
          ended_at: string | null
          id: number
          last_active_at: string | null
          starts_at: string
        }
        Insert: {
          ended_at?: string | null
          id?: number
          last_active_at?: string | null
          starts_at: string
        }
        Update: {
          ended_at?: string | null
          id?: number
          last_active_at?: string | null
          starts_at?: string
        }
        Relationships: []
      }
      scrim_signups: {
        Row: {
          checked_in_at: string | null
          commitment: string
          id: number
          night_id: number
          player_id: number
          signed_up_at: string
        }
        Insert: {
          checked_in_at?: string | null
          commitment: string
          id?: number
          night_id: number
          player_id: number
          signed_up_at?: string
        }
        Update: {
          checked_in_at?: string | null
          commitment?: string
          id?: number
          night_id?: number
          player_id?: number
          signed_up_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "scrim_signups_night_id_fkey"
            columns: ["night_id"]
            isOneToOne: false
            referencedRelation: "scrim_nights"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrim_signups_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "scrim_signups_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      season_phases: {
        Row: {
          format_settings: Json | null
          format_stage_weeks: number[] | null
          phase: string
          season_id: number
          start_date: string | null
          status: Database["public"]["Enums"]["season_status_type"]
          target_win_rounds: number
          veto_format: string
        }
        Insert: {
          format_settings?: Json | null
          format_stage_weeks?: number[] | null
          phase: string
          season_id: number
          start_date?: string | null
          status?: Database["public"]["Enums"]["season_status_type"]
          target_win_rounds?: number
          veto_format?: string
        }
        Update: {
          format_settings?: Json | null
          format_stage_weeks?: number[] | null
          phase?: string
          season_id?: number
          start_date?: string | null
          status?: Database["public"]["Enums"]["season_status_type"]
          target_win_rounds?: number
          veto_format?: string
        }
        Relationships: [
          {
            foreignKeyName: "season_phases_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
        ]
      }
      season_players: {
        Row: {
          id: number
          player_id: number
          season_id: number
        }
        Insert: {
          id?: number
          player_id: number
          season_id: number
        }
        Update: {
          id?: number
          player_id?: number
          season_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "season_players_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "season_players_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "season_players_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
        ]
      }
      season_schedule_draft_byes: {
        Row: {
          draft_week_id: number
          player_id: number
        }
        Insert: {
          draft_week_id: number
          player_id: number
        }
        Update: {
          draft_week_id?: number
          player_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "season_schedule_draft_byes_draft_week_id_fkey"
            columns: ["draft_week_id"]
            isOneToOne: false
            referencedRelation: "season_schedule_draft_weeks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "season_schedule_draft_byes_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "season_schedule_draft_byes_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      season_schedule_draft_matches: {
        Row: {
          draft_week_id: number
          id: number
          match_number: number
          pod_number: number | null
          division: number | null
          shirts_player1_id: number
          shirts_player2_id: number
          skins_player1_id: number
          skins_player2_id: number
        }
        Insert: {
          draft_week_id: number
          id?: number
          match_number: number
          pod_number?: number | null
          division?: number | null
          shirts_player1_id: number
          shirts_player2_id: number
          skins_player1_id: number
          skins_player2_id: number
        }
        Update: {
          draft_week_id?: number
          id?: number
          match_number?: number
          pod_number?: number | null
          division?: number | null
          shirts_player1_id?: number
          shirts_player2_id?: number
          skins_player1_id?: number
          skins_player2_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "season_schedule_draft_matches_draft_week_id_fkey"
            columns: ["draft_week_id"]
            isOneToOne: false
            referencedRelation: "season_schedule_draft_weeks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_shirts_player1_id_fkey"
            columns: ["shirts_player1_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_shirts_player1_id_fkey"
            columns: ["shirts_player1_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_shirts_player2_id_fkey"
            columns: ["shirts_player2_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_shirts_player2_id_fkey"
            columns: ["shirts_player2_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_skins_player1_id_fkey"
            columns: ["skins_player1_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_skins_player1_id_fkey"
            columns: ["skins_player1_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_skins_player2_id_fkey"
            columns: ["skins_player2_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "season_schedule_draft_matches_skins_player2_id_fkey"
            columns: ["skins_player2_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      season_schedule_draft_weeks: {
        Row: {
          id: number
          season_id: number
          week_number: number
        }
        Insert: {
          id?: number
          season_id: number
          week_number: number
        }
        Update: {
          id?: number
          season_id?: number
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "season_schedule_draft_weeks_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
        ]
      }
      seasons: {
        Row: {
          buy_in_amount: number | null
          id: number
          map_pool: string[] | null
          name: string
          schedule_requirement: string
        }
        Insert: {
          buy_in_amount?: number | null
          id?: number
          map_pool?: string[] | null
          name: string
          schedule_requirement?: string
        }
        Update: {
          buy_in_amount?: number | null
          id?: number
          map_pool?: string[] | null
          name?: string
          schedule_requirement?: string
        }
        Relationships: []
      }
      superlative_polls: {
        Row: {
          is_open: boolean
          season_id: number
        }
        Insert: {
          is_open?: boolean
          season_id: number
        }
        Update: {
          is_open?: boolean
          season_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "superlative_polls_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: true
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
        ]
      }
      superlative_votes: {
        Row: {
          id: number
          nominee_player_id: number
          superlative_id: number
          voter_player_id: number
        }
        Insert: {
          id?: number
          nominee_player_id: number
          superlative_id: number
          voter_player_id: number
        }
        Update: {
          id?: number
          nominee_player_id?: number
          superlative_id?: number
          voter_player_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "superlative_votes_nominee_player_id_fkey"
            columns: ["nominee_player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "superlative_votes_nominee_player_id_fkey"
            columns: ["nominee_player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "superlative_votes_superlative_id_fkey"
            columns: ["superlative_id"]
            isOneToOne: false
            referencedRelation: "superlatives"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "superlative_votes_voter_player_id_fkey"
            columns: ["voter_player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "superlative_votes_voter_player_id_fkey"
            columns: ["voter_player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
        ]
      }
      superlatives: {
        Row: {
          id: number
          position: number
          season_id: number
          title: string
        }
        Insert: {
          id?: number
          position: number
          season_id: number
          title: string
        }
        Update: {
          id?: number
          position?: number
          season_id?: number
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "superlatives_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
        ]
      }
      survey_responses: {
        Row: {
          answers: Json
          id: number
          player_id: number
          submitted_at: string
          survey_id: number
          updated_at: string
        }
        Insert: {
          answers?: Json
          id?: number
          player_id: number
          submitted_at?: string
          survey_id: number
          updated_at?: string
        }
        Update: {
          answers?: Json
          id?: number
          player_id?: number
          submitted_at?: string
          survey_id?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "survey_responses_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "survey_responses_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "survey_responses_survey_id_fkey"
            columns: ["survey_id"]
            isOneToOne: false
            referencedRelation: "surveys"
            referencedColumns: ["id"]
          },
        ]
      }
      surveys: {
        Row: {
          closed_at: string | null
          id: number
          questions: Json
          season_id: number
        }
        Insert: {
          closed_at?: string | null
          id?: number
          questions: Json
          season_id: number
        }
        Update: {
          closed_at?: string | null
          id?: number
          questions?: Json
          season_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "surveys_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: true
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
        ]
      }
      week_byes: {
        Row: {
          player_id: number
          week_id: number
        }
        Insert: {
          player_id: number
          week_id: number
        }
        Update: {
          player_id?: number
          week_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "week_byes_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "player_season_leaderboard"
            referencedColumns: ["player_id"]
          },
          {
            foreignKeyName: "week_byes_player_id_fkey"
            columns: ["player_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "week_byes_week_id_fkey"
            columns: ["week_id"]
            isOneToOne: false
            referencedRelation: "weeks"
            referencedColumns: ["id"]
          },
        ]
      }
      weeks: {
        Row: {
          id: number
          phase: string
          season_id: number | null
          week_number: number
        }
        Insert: {
          id?: number
          phase?: string
          season_id?: number | null
          week_number: number
        }
        Update: {
          id?: number
          phase?: string
          season_id?: number | null
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "weeks_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "weeks_season_phase_fkey"
            columns: ["season_id", "phase"]
            isOneToOne: false
            referencedRelation: "season_phases"
            referencedColumns: ["season_id", "phase"]
          },
        ]
      }
    }
    Views: {
      player_season_leaderboard: {
        Row: {
          kd_ratio: number | null
          matches_lost: number | null
          matches_played: number | null
          matches_won: number | null
          overall_adr: number | null
          player_id: number | null
          player_name: string | null
          season_id: number | null
          total_damage: number | null
          total_deaths: number | null
          total_kills: number | null
          total_rounds_played: number | null
          win_rate_percentage: number | null
        }
        Relationships: [
          {
            foreignKeyName: "weeks_season_id_fkey"
            columns: ["season_id"]
            isOneToOne: false
            referencedRelation: "seasons"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      claim_scrim_match_start: {
        Args: { p_match_id: number; p_revision?: number }
        Returns: number
      }
      change_season_roster: {
        Args: {
          p_on_roster: boolean
          p_player_id: number
          p_season_id: number
          p_self_service?: boolean
          p_void_played?: boolean
        }
        Returns: Json
      }
      clear_season_schedule_draft: {
        Args: { p_season_id: number }
        Returns: undefined
      }
      confirm_season_schedule_draft: {
        Args: { p_season_id: number; p_weeks: Json }
        Returns: Json
      }
      delete_season_schedule_draft: {
        Args: { p_season_id: number }
        Returns: Json
      }
      delete_upcoming_season: {
        Args: { p_season_id: number }
        Returns: undefined
      }
      discard_scrim_match: {
        Args: { p_match_id: number; p_revision: number }
        Returns: undefined
      }
      generate_season_schedule_draft: {
        Args: { p_format_settings?: Json; p_requirement?: string; p_season_id: number; p_weeks: Json }
        Returns: Json
      }
      leave_scrim_night: {
        Args: { p_night_id: number; p_player_id: number }
        Returns: boolean
      }
      lock_and_check_season_materialized: {
        Args: { p_season_id: number }
        Returns: boolean
      }
      lock_scrim_match_at_revision: {
        Args: { p_match_id: number; p_revision: number }
        Returns: undefined
      }
      queue_scrim_matches: {
        Args: { p_matches: Json; p_night_id: number }
        Returns: number[]
      }
      reconcile_gauntlet_draft: {
        Args: {
          p_delete_pod_ids: number[]
          p_new_pods: Json
          p_slot_rewrite_pod_ids: number[]
          p_slots: Json
          p_updated_pods: Json
        }
        Returns: Json
      }
      reopen_scrim_night: {
        Args: { p_night_id: number }
        Returns: undefined
      }
      replace_gauntlet_shape: {
        Args: { p_phase: Json; p_pods: Json; p_season_id: number }
        Returns: string
      }
      set_gauntlet_veto_format: {
        Args: { p_season_id: number; p_veto: string }
        Returns: string
      }
      reorder_superlatives: {
        Args: { p_order: number[]; p_season_id: number }
        Returns: undefined
      }
      replace_superlative_votes: {
        Args: { p_season_id: number; p_superlative_ids: number[]; p_votes: Json; p_voter_player_id: number }
        Returns: boolean
      }
      replace_survey_questions: {
        Args: { p_open: boolean; p_questions: Json; p_survey_id: number }
        Returns: boolean
      }
      reset_superlative_votes: {
        Args: { p_season_id: number }
        Returns: undefined
      }
      reset_survey: {
        Args: { p_survey_id: number }
        Returns: undefined
      }
      rollback_season_schedule_draft: {
        Args: { p_season_id: number }
        Returns: Json
      }
      save_season_schedule_draft: {
        Args: { p_requirement?: string; p_season_id: number; p_weeks: Json }
        Returns: Json
      }
      save_survey_response: {
        Args: { p_answers: Json; p_player_id: number; p_survey_id: number }
        Returns: boolean
      }
      schedule_match_reminder: {
        Args: { p_match_id: number; p_scheduled_at: string }
        Returns: boolean
      }
      schedule_one_shot_post: {
        Args: { p_body: Json; p_fire_at: string; p_job_name: string; p_path: string }
        Returns: boolean
      }
      scrim_night_end: {
        Args: { p_ended_at: string; p_last_active_at: string; p_starts_at: string }
        Returns: string
      }
      set_scrim_match_lineup: {
        Args: { p_match_id: number; p_shirts: number[]; p_skins: number[] }
        Returns: undefined
      }
      set_season_signups_lock: {
        Args: { p_locked: boolean; p_season_id: number }
        Returns: Json
      }
      set_season_buy_in: {
        Args: { p_amount: number | null; p_season_id: number }
        Returns: Json
      }
      set_season_format_settings: {
        Args: { p_expected_planned: number[]; p_season_id: number; p_settings: Json }
        Returns: Json
      }
      start_scrim_night: {
        Args: { p_commitment: string; p_player_id: number; p_starts_at: string }
        Returns: number
      }
      touch_scrim_night: {
        Args: { p_night_id: number }
        Returns: undefined
      }
      update_scrim_match: {
        Args: {
          p_map: string | null
          p_match_id: number
          p_revision: number
          p_shirts: number[] | null
          p_side_choice: string | null
          p_skins: number[] | null
          p_workshop_id: string | null
        }
        Returns: number
      }
    }
    Enums: {
      faction_side_type: "SHIRTS" | "SKINS"
      season_status_type: "ARCHIVED" | "LOCKED" | "ACTIVE" | "UPCOMING"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      faction_side_type: ["SHIRTS", "SKINS"],
      season_status_type: ["ARCHIVED", "LOCKED", "ACTIVE", "UPCOMING"],
    },
  },
} as const
