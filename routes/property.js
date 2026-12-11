const express = require('express');
const multer = require('multer');
const router = express.Router();
const db = require('../db');
const cloudinary = require('cloudinary').v2;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB per image
  }
}).fields([
  { name: 'mainImage', maxCount: 1 },
  { name: 'interiorImage1', maxCount: 1 },
  { name: 'interiorImage2', maxCount: 1 },
  { name: 'interiorImage3', maxCount: 1 }
]);

const uploadToCloudinary = (file) => {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'renty/properties', resource_type: 'image' },
      (error, result) => {
        if (error) return reject(error);
        resolve(result.secure_url);
      }
    );

    stream.end(file.buffer);
  });
};
// POST route to add a new property

router.post('/', upload, async (req, res) => {
  try {
    const {
      title,
      address,
      price,
      agentId,
      region,
      university,
      bathrooms,
      toilets,
      rooms,
      kitchens
    } = req.body;

    if (!req.files ||
        !req.files.mainImage ||
        !req.files.interiorImage1 ||
        !req.files.interiorImage2 ||
        !req.files.interiorImage3) {
      return res.status(400).json({
        error: 'All image uploads are required.'
      });
    }

    if (!agentId || !Number.isInteger(Number(agentId))) {
      return res.status(400).json({
        error: 'A valid agent ID is required.'
      });
    }

    // Upload all four images to Cloudinary
    const [
      mainImage,
      interiorImage1,
      interiorImage2,
      interiorImage3
    ] = await Promise.all([
      uploadToCloudinary(req.files.mainImage[0]),
      uploadToCloudinary(req.files.interiorImage1[0]),
      uploadToCloudinary(req.files.interiorImage2[0]),
      uploadToCloudinary(req.files.interiorImage3[0])
    ]);

    const query = `
      INSERT INTO properties
      (title, address, price, agentId, region, university,
       mainImage, interiorImage1, interiorImage2,
       interiorImage3, bathrooms, toilets, rooms, kitchens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const values = [
      title,
      address,
      price,
      agentId,
      region,
      university,
      mainImage,
      interiorImage1,
      interiorImage2,
      interiorImage3,
      bathrooms,
      toilets,
      rooms,
      kitchens
    ];

    db.query(query, values, (error, results) => {
      if (error) {
        console.error('Database insertion error:', error);
        return res.status(500).json({
          error: 'Error adding property.'
        });
      }

      res.status(201).json({
        message: 'Property added successfully.',
        propertyId: results.insertId,
        images: {
          mainImage,
          interiorImage1,
          interiorImage2,
          interiorImage3
        }
      });
    });

  } catch (error) {
    console.error('Cloudinary upload error:', error);

    res.status(500).json({
      error: 'Property image upload failed.',
      details: error.message
    });
  }
});
// PUT route to update a property

router.put('/:id', upload, async (req, res) => {
  try {
    const { id } = req.params;

    const {
      title,
      address,
      region,
      university,
      price,
      bathrooms,
      toilets,
      rooms,
      kitchens
    } = req.body;

    const updates = {
      title,
      address,
      region,
      university,
      price,
      bathrooms,
      toilets,
      rooms,
      kitchens
    };

    // Only upload images that were actually changed
    const imageFields = [
      'mainImage',
      'interiorImage1',
      'interiorImage2',
      'interiorImage3'
    ];

    for (const field of imageFields) {
      if (req.files && req.files[field]) {
        updates[field] = await uploadToCloudinary(
          req.files[field][0]
        );
      }
    }

    db.query(
      'UPDATE properties SET ? WHERE id = ?',
      [updates, id],
      (error, results) => {
        if (error) {
          console.error('Property update error:', error);
          return res.status(500).json({
            message: 'Error updating property.'
          });
        }

        res.status(200).json({
          message: 'Property updated successfully.'
        });
      }
    );

  } catch (error) {
    console.error('Cloudinary update error:', error);

    res.status(500).json({
      message: 'Property image update failed.',
      error: error.message
    });
  }
});


// DELETE route to remove a property
router.delete('/delete/:id', (req, res) => {
  const { id } = req.params;

  const query = 'DELETE FROM properties WHERE id = ?';
  db.query(query, [id], (error, results) => {
    if (error) {
      console.error('Error deleting property:', error);
      return res.status(500).json({ message: 'Error deleting property.', error });
    }
    res.status(200).json({ message: 'Property deleted successfully.' });
  });
});
router.get('/search/:query', (req, res) => {
  const { query } = req.params;
  if (!query) {
    return res.status(400).json({ error: 'Query parameter is required.' });
  }
  const searchQuery = `SELECT * FROM properties WHERE university = ?`;

  db.query(searchQuery, [query], (err, results) => {
    if (err) {
      console.error('Error fetching search results:', err);
      return res.status(500).json({ error: 'Error fetching search results.' });
    }

    res.json(results); // Array of property objects matching the university
  });
});
router.get('/', (req, res) => {
  const query = 'SELECT * FROM properties';
  db.query(query, (err, results) => {
    if (err) {
      console.error('Error fetching properties:', err);
      res.status(500).json({ error: 'Failed to fetch properties.' });
    } else {
      res.json(results);
    }
  });
});

// GET route to fetch properties by agentId
router.get('/:agentId', (req, res) => {
  const { agentId } = req.params;

  const query = 'SELECT * FROM properties WHERE agentId = ?';
  db.query(query, [agentId], (err, results) => {
    if (err) {
      console.error('Error fetching properties:', err);
      res.status(500).json({ error: 'Failed to fetch properties.' });
    } else {
      res.json(results);
    }
  });
});

// GET route to fetch all properties



module.exports = router;
