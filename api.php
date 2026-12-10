<?php
/**
 * Allpanel777 PHP Backend Controller
 * 100% Pure PHP - Compatible with cPanel, Apache, LiteSpeed, Nginx
 */

// Error handling
error_reporting(0);
ini_set('display_errors', 0);

// CORS Headers
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: *');
header('Content-Type: application/json; charset=utf-8');

// Preflight OPTIONS
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Session
if (session_status() === PHP_SESSION_NONE) {
    session_start();
}

if (!isset($_SESSION['user'])) {
    $_SESSION['user'] = [
        'uname' => 'demoUser',
        'username' => 'demoUser',
        'token' => 'jwt_token_demo_' . time(),
        'currency' => 'INR',
        'curr' => 'INR',
        'balance' => 1500,
        'availBal' => 1500,
        'exposure' => 0,
        'exp' => 0,
        'ptype' => 1,
        'auth' => 0,
        'isDemoUser' => true,
        'login' => true,
        'rdisplay' => false,
        'ipop' => false
    ];
}

// Read JSON Body
$rawBody = file_get_contents('php://input');
$body = json_decode($rawBody, true) ?: [];

// Clean URI
$uri = $_SERVER['REQUEST_URI'];
$cleanUri = parse_url($uri, PHP_URL_PATH);
$cleanUri = ltrim($cleanUri, '/');
$baseDir = __DIR__;

// Load Catalog
$catalogFile = $baseDir . '/data/slots-catalog.json';
$catalog = [];
if (file_exists($catalogFile)) {
    $catalog = json_decode(file_get_contents($catalogFile), true) ?: [];
}

// 1. Server / Proxy Check
if (strpos($cleanUri, 'check_is_server') !== false) {
    echo json_encode([
        'status' => 'success',
        'proxy' => false,
        'hosting' => false,
        'ip' => $_SERVER['REMOTE_ADDR'] ?? '127.0.0.1',
        'country' => 'IN',
        'message' => 'success'
    ]);
    exit;
}

// 2. Login
if (strpos($cleanUri, 'api/front_open/login') !== false) {
    $isDemo = !empty($body['demo']) || !empty($body['isDemoUser']);
    $username = $body['username'] ?? $body['uname'] ?? ($isDemo ? 'demoUser' : 'demoUser');
    $token = 'jwt_token_' . bin2hex(random_bytes(16));

    $_SESSION['user']['uname'] = $username;
    $_SESSION['user']['username'] = $username;
    $_SESSION['user']['token'] = $token;
    $_SESSION['user']['isDemoUser'] = $isDemo;
    $_SESSION['user']['login'] = true;

    echo json_encode([
        'status' => 200,
        'data' => [
            'login' => true,
            'uname' => $username,
            'username' => $username,
            'token' => $token,
            'currency' => 'INR',
            'curr' => 'INR',
            'isDemoUser' => $isDemo,
            'balance' => $_SESSION['user']['balance'],
            'availBal' => $_SESSION['user']['availBal'],
            'exposure' => 0,
            'exp' => 0,
            'ptype' => 1,
            'auth' => 0,
            'rdisplay' => false,
            'ipop' => false
        ],
        'msg' => 'Login successful'
    ]);
    exit;
}

// 3. User Data
if (strpos($cleanUri, 'api/front_l_p/userdata') !== false) {
    echo json_encode([
        'status' => 200,
        'data' => [
            'login' => true,
            'uname' => $_SESSION['user']['uname'],
            'username' => $_SESSION['user']['username'],
            'token' => $_SESSION['user']['token'],
            'currency' => 'INR',
            'curr' => 'INR',
            'balance' => $_SESSION['user']['balance'],
            'availBal' => $_SESSION['user']['availBal'],
            'exposure' => $_SESSION['user']['exposure'],
            'exp' => $_SESSION['user']['exp'],
            'ptype' => 1,
            'auth' => 0,
            'isDemoUser' => $_SESSION['user']['isDemoUser']
        ],
        'msg' => 'Success'
    ]);
    exit;
}

// 4. Register
if (strpos($cleanUri, 'api/front_open/register') !== false) {
    $username = $body['username'] ?? $body['uname'] ?? 'newUser';
    $token = 'jwt_token_' . bin2hex(random_bytes(16));

    $_SESSION['user']['uname'] = $username;
    $_SESSION['user']['username'] = $username;
    $_SESSION['user']['token'] = $token;
    $_SESSION['user']['isDemoUser'] = false;
    $_SESSION['user']['login'] = true;

    echo json_encode([
        'status' => 200,
        'data' => [
            'login' => true,
            'uname' => $username,
            'username' => $username,
            'token' => $token,
            'currency' => 'INR',
            'curr' => 'INR',
            'isDemoUser' => false,
            'balance' => 1500,
            'availBal' => 1500,
            'exposure' => 0,
            'exp' => 0,
            'ptype' => 1,
            'auth' => 0,
            'rdisplay' => false,
            'ipop' => false
        ],
        'msg' => 'Registered successfully'
    ]);
    exit;
}

// 5. Logout
if (strpos($cleanUri, 'api/front_open/logout') !== false) {
    $_SESSION['user']['login'] = false;
    echo json_encode(['status' => 200, 'data' => null, 'msg' => 'Logged out']);
    exit;
}

// 6. Casino Provider List
if (strpos($cleanUri, 'casino/providerlist') !== false) {
    $providers = !empty($catalog['providers']) ? $catalog['providers'] : [
        ['pid' => 1, 'pname' => 'JILI Games', 'type' => 'slot'],
        ['pid' => 2, 'pname' => 'Spribe', 'type' => 'crash'],
        ['pid' => 3, 'pname' => 'Pragmatic Play', 'type' => 'slot'],
        ['pid' => 4, 'pname' => 'PG Soft', 'type' => 'slot'],
        ['pid' => 5, 'pname' => 'FastSpin', 'type' => 'slot'],
        ['pid' => 6, 'pname' => 'JDB / Crash Games', 'type' => 'crash']
    ];
    echo json_encode([
        'status' => 200,
        'success' => true,
        'msg' => 'success',
        'data' => $providers
    ]);
    exit;
}

// 7. Casino Categories List
if (strpos($cleanUri, 'casino/catlist') !== false) {
    $categories = !empty($catalog['categories']) ? $catalog['categories'] : [
        ['cid' => 1, 'cname' => 'All Slots'],
        ['cid' => 2, 'cname' => 'Crash & Instant'],
        ['cid' => 3, 'cname' => 'Fishing'],
        ['cid' => 4, 'cname' => 'Table & Card'],
        ['cid' => 5, 'cname' => 'Popular']
    ];
    echo json_encode([
        'status' => 200,
        'success' => true,
        'msg' => 'success',
        'data' => $categories
    ]);
    exit;
}

// 8. Aviator / Spribe / Crash Games List
if (strpos($cleanUri, 'casino/aviatorlist') !== false) {
    $allGames = !empty($catalog['games']) ? $catalog['games'] : [];
    $crashList = array_values(array_filter($allGames, function($g) {
        return (isset($g['cid']) && (int)$g['cid'] === 2) || (isset($g['pid']) && in_array((int)$g['pid'], [2, 6]));
    }));
    $mapped = array_map(function($g) {
        $img = ltrim(preg_replace('#^/other/#', '', $g['imgpath'] ?? ''), '/');
        return [
            'cid' => 66,
            'gid' => $g['game_uid'] ?? $g['gid'],
            'gmid' => $g['game_uid'] ?? $g['gmid'],
            'gname' => $g['gname'] ?? '',
            'gtype' => 'spribe',
            'imgpath' => $img,
            'type' => 'fantacy',
            'rtp' => '97%'
        ];
    }, $crashList);
    echo json_encode([
        'status' => 200,
        'success' => true,
        'msg' => 'success',
        'data' => $mapped
    ]);
    exit;
}

// 9. Casino Slot Games List
if (strpos($cleanUri, 'casino/slotlist') !== false) {
    $cid = $_GET['cid'] ?? $body['cid'] ?? null;
    $pid = $_GET['pid'] ?? $body['pid'] ?? null;
    $search = $_GET['search'] ?? $body['search'] ?? null;
    $allGames = !empty($catalog['games']) ? $catalog['games'] : [];

    if ($pid !== null && $pid !== '') {
        $allGames = array_filter($allGames, function($g) use ($pid) {
            return (int)($g['pid'] ?? 0) === (int)$pid;
        });
    }
    if ($cid !== null && $cid !== '' && (int)$cid !== 1) {
        $allGames = array_filter($allGames, function($g) use ($cid) {
            return (int)($g['cid'] ?? 0) === (int)$cid;
        });
    }
    if ($search !== null && $search !== '') {
        $q = strtolower(trim((string)$search));
        $allGames = array_filter($allGames, function($g) use ($q) {
            return strpos(strtolower($g['gname'] ?? ''), $q) !== false || strpos(strtolower($g['gid'] ?? ''), $q) !== false;
        });
    }

    echo json_encode([
        'status' => 200,
        'success' => true,
        'msg' => 'success',
        'data' => array_values($allGames)
    ]);
    exit;
}

// 10. Casino Game Launch (Oxentech API)
if (strpos($cleanUri, 'api/front/casino/launch') !== false && strpos($cleanUri, 'launchother') === false) {
    $cid = $body['cid'] ?? $_GET['cid'] ?? '';
    $gid = $body['gid'] ?? $_GET['gid'] ?? '';
    $gmid = $body['gmid'] ?? $_GET['gmid'] ?? '';
    $device = $body['device'] ?? $_GET['device'] ?? 'web';
    $targetUid = trim((string)($gid ?: $gmid));

    if (($gmid === '1' && $cid === '66') || $gid === '192' || strcasecmp($targetUid, 'aviator') === 0 || strcasecmp($targetUid, 'spribe_aviator') === 0) {
        $targetUid = 'a04d1f3eb8ccec8a4823bdf18e3f0e84';
    }

    $allGames = !empty($catalog['games']) ? $catalog['games'] : [];
    foreach ($allGames as $g) {
        if (strcasecmp($g['code'] ?? '', $targetUid) === 0 || strcasecmp($g['game_uid'] ?? '', $targetUid) === 0 || strcasecmp($g['gid'] ?? '', $targetUid) === 0 || strcasecmp($g['gname'] ?? '', $targetUid) === 0) {
            $targetUid = $g['game_uid'] ?? $targetUid;
            break;
        }
    }

    $username = $_SESSION['user']['username'] ?? $_SESSION['user']['uname'] ?? 'demoUser';
    $siteOrigin = (isset($_SERVER['HTTPS']) && $_SERVER['HTTPS'] === 'on' ? 'https://' : 'http://') . ($_SERVER['HTTP_HOST'] ?? 'localhost');

    $launchUrl = null;
    $resellerId = 225;
    $apiToken = '0a649b77e5079d56b631ea3dbb061a981e';

    if (preg_match('/^[a-f0-9]{32}$/i', $targetUid) || preg_match('/^(spribe_|pragmatic_|jili_|vs\d+)/i', $targetUid)) {
        foreach (['seamless', 'transfer'] as $mode) {
            $payload = json_encode([
                'reseller_id' => $resellerId,
                'player_id' => (string)$username,
                'game_uid' => (string)$targetUid,
                'mode' => $mode,
                'currency_code' => 'INR',
                'home_url' => $siteOrigin . '/'
            ]);

            $ch = curl_init('https://api.oxentech.asia/api/v1/game/launch');
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
            curl_setopt($ch, CURLOPT_POST, true);
            curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
            curl_setopt($ch, CURLOPT_TIMEOUT, 6);
            curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
            curl_setopt($ch, CURLOPT_HTTPHEADER, [
                'Content-Type: application/json',
                'Accept: application/json',
                'api-token: ' . $apiToken,
                'Origin: https://phbjl.com',
                'Referer: https://phbjl.com/'
            ]);
            $resp = curl_exec($ch);
            $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);

            if ($httpCode === 200 && $resp) {
                $parsed = json_decode($resp, true);
                if (!empty($parsed['game_launch_url'])) {
                    $launchUrl = $parsed['game_launch_url'];
                    break;
                }
            }
        }
    }

    if ($launchUrl) {
        echo json_encode([
            'status' => 200,
            'success' => true,
            'msg' => 'success',
            'data' => $launchUrl
        ]);
        exit;
    }

    $fallbackUrl = "/casino/play?cid=" . urlencode($cid) . "&gid=" . urlencode($gid) . "&gmid=" . urlencode($gmid) . "&device=" . urlencode($device);
    echo json_encode([
        'status' => 200,
        'success' => true,
        'msg' => 'success',
        'data' => $fallbackUrl
    ]);
    exit;
}

// 11. Oxentech Seamless Webhook Callback
if (strpos($cleanUri, 'casino/callback') !== false || strpos($cleanUri, 'oxentech/webhook') !== false || strpos($cleanUri, 'seamless/callback') !== false) {
    $action = strtolower(trim($body['action'] ?? ''));
    $amount = (float)($body['amount'] ?? 0);
    $currentBalance = isset($_SESSION['user']['balance']) ? (float)$_SESSION['user']['balance'] : 1500.0;

    if ($action === 'balance') {
        echo json_encode(['status' => 'SUCCESS', 'balance' => round($currentBalance, 2)]);
        exit;
    }
    if ($action === 'bet') {
        if ($currentBalance < $amount) {
            http_response_code(400);
            echo json_encode(['status' => 'FAILED', 'error' => 'INSUFFICIENT_FUNDS']);
            exit;
        }
        $newBalance = $currentBalance - $amount;
        $_SESSION['user']['balance'] = $newBalance;
        $_SESSION['user']['availBal'] = $newBalance;
        echo json_encode(['status' => 'SUCCESS', 'balance' => round($newBalance, 2)]);
        exit;
    }
    if ($action === 'win') {
        $newBalance = $currentBalance + $amount;
        $_SESSION['user']['balance'] = $newBalance;
        $_SESSION['user']['availBal'] = $newBalance;
        echo json_encode(['status' => 'SUCCESS', 'balance' => round($newBalance, 2)]);
        exit;
    }
    if ($action === 'refund') {
        $newBalance = $currentBalance + $amount;
        $_SESSION['user']['balance'] = $newBalance;
        $_SESSION['user']['availBal'] = $newBalance;
        echo json_encode(['status' => 'SUCCESS', 'balance' => round($newBalance, 2)]);
        exit;
    }

    echo json_encode(['status' => 'SUCCESS', 'balance' => round($currentBalance, 2)]);
    exit;
}

// 12. Check Local Mock Files
$jsonCandidates = [
    $baseDir . '/' . $cleanUri . '.json',
    $baseDir . '/www.allpanel777.now/' . $cleanUri . '.json',
    $baseDir . '/api/' . basename($cleanUri) . '.json',
    $baseDir . '/' . str_replace('.html', '', $cleanUri) . '.json',
    $baseDir . '/www.allpanel777.now/' . str_replace('.html', '', $cleanUri) . '.json',
];

foreach ($jsonCandidates as $candidate) {
    if (file_exists($candidate) && is_file($candidate)) {
        echo file_get_contents($candidate);
        exit;
    }
}

// 13. Buttons List
if (strpos($cleanUri, 'buttonlist') !== false || strpos($cleanUri, 'getbuttonlist') !== false) {
    echo json_encode([
        'status' => 200,
        'data' => [
            ['name' => '100', 'price' => 100],
            ['name' => '500', 'price' => 500],
            ['name' => '1000', 'price' => 1000],
            ['name' => '5000', 'price' => 5000],
            ['name' => '10000', 'price' => 10000],
            ['name' => '25000', 'price' => 25000],
        ],
        'msg' => 'Success'
    ]);
    exit;
}

// 14. Fallback Generic API
echo json_encode([
    'status' => 200,
    'success' => true,
    'data' => [],
    'msg' => 'Success'
]);
