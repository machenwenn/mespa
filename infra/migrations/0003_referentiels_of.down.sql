-- 0003 (retour arrière) : supprimer référentiels, OF, références, instantanés et avancement.

DROP TABLE IF EXISTS work_order_progress;
DROP TABLE IF EXISTS work_order_snapshot;
DROP TABLE IF EXISTS work_order_external_ref;
DROP TABLE IF EXISTS work_order;
DROP TABLE IF EXISTS calendar_assignment;
DROP TABLE IF EXISTS calendar_exception;
DROP TABLE IF EXISTS calendar_shift;
DROP TABLE IF EXISTS calendar_cycle;
DROP TABLE IF EXISTS calendar;
DROP TABLE IF EXISTS staffing_window;
DROP TABLE IF EXISTS workforce_pool;
DROP TABLE IF EXISTS resource_slot;
DROP TABLE IF EXISTS resource;
DROP TABLE IF EXISTS section;
DROP TABLE IF EXISTS site;
