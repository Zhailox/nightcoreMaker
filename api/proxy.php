<?php

declare(strict_types=1);

/* Evita que avisos o warnings HTML contaminen respuestas JSON o binarias */
ini_set('display_errors', '0');
ini_set('memory_limit', '64M');
set_time_limit(25);

const MAX_SEARCH_BYTES = 2097152;
const MAX_IMAGE_BYTES = 4194304;

/* Envía una respuesta JSON con el código HTTP indicado y termina la ejecución */
function sendJsonError(int $statusCode, string $message): void
{
    http_response_code($statusCode);
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    echo json_encode(
        ['error' => $message],
        JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
    );
    exit;
}

/* Limita peticiones por minuto y concurrencia con respaldo usleep en serverless */
function enforceAtomicThrottle(int $bucketId, int $maxRequestsPerMinute, int $maxConcurrent): void
{
    if (
        function_exists('apcu_add')
        && function_exists('apcu_inc')
        && filter_var(ini_get('apc.enabled'), FILTER_VALIDATE_BOOLEAN)
    ) {
        $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
        $ipHash = hash('sha256', $ip . '_' . $bucketId);
        $minuteWindow = (int) floor(time() / 60);

        $rateKey = 'rl_' . $ipHash . '_' . $minuteWindow;
        apcu_add($rateKey, 0, 60);
        $count = (int) apcu_inc($rateKey);
        if ($count > $maxRequestsPerMinute) {
            sendJsonError(429, 'Estás pidiendo fondos muy rápido. Espera un minuto e intenta de nuevo.');
        }

        $concKey = 'conc_' . $bucketId;
        apcu_add($concKey, 0, 20);
        $active = (int) apcu_inc($concKey);
        if ($active > $maxConcurrent) {
            apcu_dec($concKey);
            sendJsonError(503, 'El servidor está descargando otros fondos ahora mismo. Intenta en unos segundos.');
        }

        register_shutdown_function(static function () use ($concKey): void {
            if (function_exists('apcu_dec')) {
                apcu_dec($concKey);
            }
        });
        return;
    }

    if (function_exists('shmop_open') && function_exists('sem_get')) {
        $ipcKey = 0x574800 + $bucketId;
        $sem = @sem_get($ipcKey, 1, 0600, true);
        if ($sem !== false && @sem_acquire($sem)) {
            $shmId = @shmop_open($ipcKey, 'c', 0600, 8);
            if ($shmId !== false) {
                $raw = shmop_read($shmId, 0, 8);
                $data = unpack('Nwin/Ncnt', $raw);
                $minuteWindow = (int) floor(time() / 60);
                $storedWindow = is_array($data) ? (int) $data['win'] : 0;
                $storedCount = ($storedWindow === $minuteWindow && is_array($data)) ? (int) $data['cnt'] : 0;

                if ($storedCount >= $maxRequestsPerMinute) {
                    shmop_close($shmId);
                    @sem_release($sem);
                    sendJsonError(429, 'Estás pidiendo fondos muy rápido. Espera un minuto e intenta de nuevo.');
                }

                shmop_write($shmId, pack('NN', $minuteWindow, $storedCount + 1), 0);
                shmop_close($shmId);
                @sem_release($sem);
                return;
            }
            @sem_release($sem);
        }
    }

    usleep(100000);
}

/* Ejecuta una petición GET con cURL hacia Wallhaven validando extensión y timeout */
function fetchRemoteWithCurl(string $url, int $timeoutSeconds, int $maxBytes): array
{
    if (!function_exists('curl_init')) {
        sendJsonError(500, 'Tu servidor local necesita activar la extensión de red de PHP para buscar en Wallhaven.');
    }

    $safeTimeout = max(1, min($timeoutSeconds, 20));
    $safeMaxBytes = max(1024, min($maxBytes, MAX_IMAGE_BYTES));

    $ch = curl_init($url);
    if ($ch === false) {
        sendJsonError(500, 'No pudimos preparar la conexión con Wallhaven ahora mismo.');
    }

    $bodyBuffer = '';
    $sizeExceeded = false;

    $curlOptions = [
        CURLOPT_RETURNTRANSFER  => false,
        CURLOPT_FOLLOWLOCATION  => false,
        CURLOPT_PROTOCOLS       => CURLPROTO_HTTPS,
        CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_TIMEOUT         => $safeTimeout,
        CURLOPT_CONNECTTIMEOUT  => 5,
        CURLOPT_MAXFILESIZE     => $safeMaxBytes,
        CURLOPT_WRITEFUNCTION   => function ($ch, string $chunk) use (&$bodyBuffer, &$sizeExceeded, $safeMaxBytes): int {
            $chunkLen = strlen($chunk);
            if (strlen($bodyBuffer) + $chunkLen > $safeMaxBytes) {
                $sizeExceeded = true;
                return 0;
            }
            $bodyBuffer .= $chunk;
            return $chunkLen;
        },
        CURLOPT_USERAGENT       => 'NightcoreMakerPrototype/1.0',
        CURLOPT_ENCODING        => '',
        CURLOPT_HTTPHEADER      => [
            'Accept: image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            'Referer: https://wallhaven.cc/',
        ],
        CURLOPT_SSL_VERIFYPEER  => true,
        CURLOPT_SSL_VERIFYHOST  => 2,
    ];

    if (defined('CURLSSLOPT_NATIVE_CA') && !ini_get('curl.cainfo')) {
        $curlOptions[CURLOPT_SSL_OPTIONS] = CURLSSLOPT_NATIVE_CA;
    }

    curl_setopt_array($ch, $curlOptions);

    $executed = curl_exec($ch);
    $curlErrno = curl_errno($ch);
    $statusCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $contentType = (string) curl_getinfo($ch, CURLINFO_CONTENT_TYPE);

    if (PHP_VERSION_ID < 80000) {
        curl_close($ch);
    }
    unset($ch);

    if ($sizeExceeded || $curlErrno === 63) {
        sendJsonError(413, 'El archivo de Wallhaven es demasiado pesado para procesarlo.');
    }

    if ($executed === false) {
        sendJsonError(502, 'No logramos conectar con Wallhaven ahora mismo. Revisa tu internet o intenta en un ratito.');
    }

    return [
        'status'      => $statusCode,
        'contentType' => $contentType,
        'body'        => $bodyBuffer,
    ];
}

/* Atiende búsqueda en Wallhaven filtrando únicamente los parámetros permitidos */
function handleSearch(): void
{
    enforceAtomicThrottle(1, 30, 5);

    $allowedKeys = ['q', 'categories', 'purity', 'sorting', 'ratios', 'seed', 'page'];
    $params = [];

    foreach ($allowedKeys as $key) {
        if (isset($_GET[$key]) && is_string($_GET[$key])) {
            $value = trim($_GET[$key]);
            if ($value !== '' && strlen($value) <= 120) {
                $params[$key] = $value;
            }
        }
    }

    if (!isset($params['categories']) || !preg_match('/^[01]{3}$/', $params['categories'])) {
        $params['categories'] = '010';
    }
    if (!isset($params['purity']) || !preg_match('/^[01]{3}$/', $params['purity'])) {
        $params['purity'] = '100';
    }
    if (
        isset($params['sorting'])
        && !in_array($params['sorting'], ['date_added', 'relevance', 'random', 'views', 'favorites', 'toplist'], true)
    ) {
        unset($params['sorting']);
    }
    if (isset($params['ratios']) && !preg_match('/^[0-9]+x[0-9]+$/', $params['ratios'])) {
        unset($params['ratios']);
    }
    if (isset($params['seed']) && !preg_match('/^[a-zA-Z0-9]{6}$/', $params['seed'])) {
        unset($params['seed']);
    }
    if (isset($params['page'])) {
        $page = max(1, min((int) $params['page'], 1000));
        $params['page'] = (string) $page;
    }

    $targetUrl = 'https://wallhaven.cc/api/v1/search?' . http_build_query($params, '', '&', PHP_QUERY_RFC3986);
    $result = fetchRemoteWithCurl($targetUrl, 10, MAX_SEARCH_BYTES);

    $decoded = json_decode($result['body'], true);
    if (!is_array($decoded)) {
        sendJsonError(502, 'La respuesta de Wallhaven no tiene un formato válido.');
    }

    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    http_response_code($result['status'] >= 200 ? $result['status'] : 502);
    echo json_encode($decoded, JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
    exit;
}

/* Atiende descarga segura de imágenes solo desde dominios oficiales de Wallhaven */
function handleImage(): void
{
    enforceAtomicThrottle(2, 15, 3);

    $rawUrl = isset($_GET['url']) && is_string($_GET['url']) ? trim($_GET['url']) : '';
    if ($rawUrl === '' || strlen($rawUrl) > 512) {
        sendJsonError(400, 'Falta elegir qué fondo quieres descargar o el enlace es inválido.');
    }

    $parts = parse_url($rawUrl);
    if (
        $parts === false
        || isset($parts['user'], $parts['pass'], $parts['port'], $parts['fragment'], $parts['query'])
        || !isset($parts['scheme'], $parts['host'], $parts['path'])
    ) {
        sendJsonError(403, 'Formato de enlace no permitido por seguridad.');
    }

    $scheme = strtolower($parts['scheme']);
    $host = strtolower($parts['host']);
    $path = $parts['path'];

    if ($scheme !== 'https') {
        sendJsonError(403, 'Solo permitimos traer fondos oficiales de Wallhaven por seguridad.');
    }

    if ($host === 'w.wallhaven.cc') {
        $safeHost = 'w.wallhaven.cc';
    } elseif ($host === 'th.wallhaven.cc') {
        $safeHost = 'th.wallhaven.cc';
    } else {
        sendJsonError(403, 'Solo permitimos traer fondos oficiales de Wallhaven por seguridad.');
    }

    if (
        !preg_match(
            '#^/(full|lg|orig|small)/([a-z0-9]{2})/((?:wallhaven-)?[a-z0-9]+\.(?:jpg|jpeg|png|webp))$#i',
            $path,
            $matches
        )
    ) {
        sendJsonError(403, 'Solo permitimos traer fondos oficiales de Wallhaven por seguridad.');
    }

    $safePath = '/' . strtolower($matches[1]) . '/' . strtolower($matches[2]) . '/' . $matches[3];
    $cleanUrl = 'https://' . $safeHost . $safePath;
    $result = fetchRemoteWithCurl($cleanUrl, 15, MAX_IMAGE_BYTES);

    if ($result['status'] < 200 || $result['status'] >= 300) {
        sendJsonError(
            502,
            'Wallhaven no nos dejó bajar esa imagen ahora mismo. Prueba eligiendo otro fondo o sube uno de tu PC.'
        );
    }

    $mime = strtolower(trim(explode(';', $result['contentType'])[0]));
    if ($mime === 'image/jpeg') {
        $safeMime = 'image/jpeg';
    } elseif ($mime === 'image/png') {
        $safeMime = 'image/png';
    } elseif ($mime === 'image/webp') {
        $safeMime = 'image/webp';
    } else {
        sendJsonError(502, 'Ese enlace no devolvió una imagen válida. Prueba con otro fondo.');
    }
    header('Content-Type: ' . $safeMime);
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'");
    header('Cache-Control: public, max-age=3600');
    echo $result['body'];
    exit;
}

/* Enruta la petición entrante según el parámetro action */
$action = isset($_GET['action']) && is_string($_GET['action']) ? $_GET['action'] : '';
if ($action === 'search') {
    handleSearch();
} elseif ($action === 'image') {
    handleImage();
} else {
    sendJsonError(400, 'Pedido no reconocido. Prueba recargando la página.');
}