<?php
/**
 * Allpanel777 Main Entry Point (PHP)
 */
if (file_exists(__DIR__ . '/index.html')) {
    include __DIR__ . '/index.html';
} else {
    echo "Index file not found.";
}
