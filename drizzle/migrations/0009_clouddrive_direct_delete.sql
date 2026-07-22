UPDATE library
SET trash_capability = 'direct',
    trash_reason = 'CloudDrive direct deletion is enabled; provider-side recycle bin applies'
WHERE trash_capability != 'available'
  AND id IN (
    SELECT library_id
    FROM library_root
    WHERE lower(replace(normalized_path, '\', '/')) LIKE '//clouddrive/%'
       OR lower(replace(normalized_path, '\', '/')) LIKE '%/clouddrive/%'
       OR lower(replace(normalized_path, '\', '/')) LIKE 'clouddrive:/%'
  );
