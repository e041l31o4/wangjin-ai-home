# WANGJIN AI HOME｜3D 智慧賞屋

從 2D 家配圖建立可互動的概念 3D 室內空間，提供家具配置、動線檢查與室內漫遊。專案以瀏覽器端運算為主，不依賴付費 AI API。

## 目前功能

- JPG、PNG、WebP 家配圖上傳與本機保存（IndexedDB）。
- 家配圖灰階／線條分析、牆線候選編輯、門窗候選確認。
- 房間分區、尺寸調整、比例校正與牆面配置。
- 基礎 3D 與家具情境模式、不同材質與照明切換。
- 房間類型家具範本及智慧配置。
- 家具新增、編輯、拖曳、旋轉、複製與刪除。
- 家具碰撞、門口淨空、走道、床櫃、廚房及衛浴配置提示。
- 3D 鏡頭滑鼠／觸控拖曳旋轉、縮放，以及第一人稱漫遊。
- JSON 專案匯入／匯出與瀏覽器本機自動保存。

## 本機開發

```bash
npm install
npm run dev
```

正式建置：

```bash
npm run build
npm run preview
```

## 免費部署

GitHub Actions 工作流程位於 `.github/workflows/deploy-pages.yml`。首次部署前，Repository 管理者需到 Settings → Pages → Build and deployment，將 Source 設為 GitHub Actions；完成一次性設定後，推送至 `main` 就會自動建置及部署。

## 重要限制

- 自動分析屬於影像線條與幾何啟發式，不是完整語意 AI；牆線、門窗及房間候選都需要人工確認。
- 單張 2D 家配圖無法可靠推知未標註的尺寸、高度、材質、牆體厚度及遮蔽資訊。
- 3D 結果是可編輯的概念估算模型，不可當作施工圖、精準測量或照片級重建。
- 專案與上傳圖片目前保存在使用者自己的瀏覽器；清除瀏覽器資料或換裝置不會自動同步。
- JSON 可攜帶專案設定；目前尚未提供雲端帳號、雲端保存及公開分享連結。
- 正式對外前仍需以多種真實家配圖測試，並完成桌機、手機及瀏覽器相容性驗收。

## 技術

- React 19、TypeScript、Vite
- Three.js
- IndexedDB、localStorage
- GitHub Actions、GitHub Pages
