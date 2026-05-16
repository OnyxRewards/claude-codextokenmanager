Add-Type -AssemblyName System.Drawing

$outDir = Join-Path $PSScriptRoot "..\assets"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$sizes = 16, 24, 32, 48, 64, 128, 256

foreach ($s in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap $s, $s, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

    $rect = New-Object System.Drawing.Rectangle 0, 0, $s, $s

    # rounded rect mask path
    $radius = [int]([Math]::Max(2, $s * 0.18))
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $radius * 2
    if ($s -le 16) {
        $path.AddRectangle($rect)
    } else {
        $path.AddArc(0, 0, $d, $d, 180, 90)
        $path.AddArc(($s - $d), 0, $d, $d, 270, 90)
        $path.AddArc(($s - $d), ($s - $d), $d, $d, 0, 90)
        $path.AddArc(0, ($s - $d), $d, $d, 90, 90)
        $path.CloseFigure()
    }

    # diagonal gradient: claude orange -> codex green
    $orange = [System.Drawing.Color]::FromArgb(255, 217, 119, 87)
    $green  = [System.Drawing.Color]::FromArgb(255, 74, 222, 128)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, $orange, $green, 45
    $g.FillPath($brush, $path)

    # subtle inner highlight (top diagonal sheen)
    $sheenPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $sheenPath.AddPolygon(@(
        (New-Object System.Drawing.Point 0, 0),
        (New-Object System.Drawing.Point $s, 0),
        (New-Object System.Drawing.Point 0, $s)
    ))
    $sheenColor1 = [System.Drawing.Color]::FromArgb(60, 255, 255, 255)
    $sheenColor2 = [System.Drawing.Color]::FromArgb(0, 255, 255, 255)
    $sheen = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, $sheenColor1, $sheenColor2, 135
    $oldClip = $g.Clip
    $g.SetClip($path)
    $g.FillPath($sheen, $sheenPath)
    $g.Clip = $oldClip

    # "T" mark — bold, centered
    $fontSize = [Math]::Max(6, [int]($s * 0.62))
    $font = New-Object System.Drawing.Font "Segoe UI", $fontSize, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $textRect = New-Object System.Drawing.RectangleF 0, ([float]($s * -0.04)), $s, $s
    $g.DrawString("T", $font, [System.Drawing.Brushes]::White, $textRect, $sf)

    $out = Join-Path $outDir "icon_$s.png"
    $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)

    $brush.Dispose(); $sheen.Dispose(); $font.Dispose(); $path.Dispose(); $sheenPath.Dispose()
    $g.Dispose(); $bmp.Dispose()

    Write-Host "wrote $out"
}
